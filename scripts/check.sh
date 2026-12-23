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

# Detects Clutter .ease({ ... }) calls whose top-level options object animates
# layout-triggering geometry properties (x, y, width, height).
# Input: output of strip_js_comments ("<line>:<code>").
# Exits 0 if one or more violations are found (matching grep semantics), 1 otherwise.
find_layout_ease_calls() {
    awk '
    BEGIN {
        in_ease = 0
        paren_depth = 0
        brace_depth = 0
        in_str = ""
        escaped = 0
        top_buf = ""
        ease_line = 0
        found = 0
    }
    {
        sep = index($0, ":")
        line_num = substr($0, 1, sep - 1)
        code = substr($0, sep + 1)
        n = length(code)
        i = 1
        while (i <= n) {
            c = substr(code, i, 1)

            if (in_str != "") {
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
                i += 1
                continue
            }

            if (!in_ease) {
                rest = substr(code, i)
                if (match(rest, /^\.ease[[:space:]]*\(/)) {
                    in_ease = 1
                    paren_depth = 1
                    brace_depth = 0
                    top_buf = ""
                    ease_line = line_num
                    i += RLENGTH
                    continue
                }
                i += 1
                continue
            }

            if (c == "(") {
                paren_depth += 1
            } else if (c == ")") {
                paren_depth -= 1
                if (paren_depth == 0) {
                    if (top_buf ~ /(^|[{,])[[:space:]]*(x|y|width|height)[[:space:]]*([:,}])/) {
                        printf "%s:%s\n", ease_line, top_buf
                        found = 1
                    }
                    in_ease = 0
                    top_buf = ""
                }
            } else if (c == "{") {
                brace_depth += 1
                if (brace_depth == 1)
                    top_buf = top_buf "{"
            } else if (c == "}") {
                if (brace_depth == 1)
                    top_buf = top_buf "}"
                if (brace_depth > 0)
                    brace_depth -= 1
            } else if (brace_depth == 1) {
                top_buf = top_buf c
            }

            i += 1
        }
        if (in_ease && brace_depth == 1)
            top_buf = top_buf " "
    }
    END {
        exit (found ? 0 : 1)
    }' "$1"
}

validate_metadata_json() {
    local meta="$1"
    local rel="$2"

    if command -v gjs >/dev/null 2>&1; then
        if ! gjs -c "const GLib = imports.gi.GLib; const [, bytes] = GLib.file_get_contents(ARGV[0]); const m = JSON.parse(new TextDecoder().decode(bytes)); const sv = m['shell-version']; if (typeof m.uuid !== 'string' || !m.uuid || typeof m.name !== 'string' || !m.name || !Array.isArray(sv) || sv.length === 0 || !sv.every(v => typeof v === 'string' && v.length > 0) || !sv.includes('50') || !sv.includes('51')) throw new Error('Missing required fields or shell-version 50/51');" "$meta" 2>/dev/null; then
            echo "[ERROR] Invalid metadata.json (must declare uuid, name, and shell-version including \"50\" and \"51\"): $rel"
            ERRORS=$((ERRORS + 1))
        fi
    elif command -v jq >/dev/null 2>&1; then
        if ! jq -e '(.uuid | type == "string" and length > 0) and (.name | type == "string" and length > 0) and (."shell-version" | type == "array" and length > 0 and all(type == "string" and length > 0) and index("50") != null and index("51") != null)' "$meta" >/dev/null 2>&1; then
            echo "[ERROR] Invalid metadata.json (must declare uuid, name, and shell-version including \"50\" and \"51\"): $rel"
            ERRORS=$((ERRORS + 1))
        fi
    elif command -v python3 >/dev/null 2>&1; then
        if ! python3 -c "import json, sys; m = json.load(open(sys.argv[1], encoding='utf-8')); sv = m.get('shell-version'); assert isinstance(m.get('uuid'), str) and m['uuid'] and isinstance(m.get('name'), str) and m['name'] and isinstance(sv, list) and len(sv) > 0 and all(isinstance(v, str) and v for v in sv) and '50' in sv and '51' in sv" "$meta" 2>/dev/null; then
            echo "[ERROR] Invalid metadata.json (must declare uuid, name, and shell-version including \"50\" and \"51\"): $rel"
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
        if grep -E '\b(spawn_command_line_sync|spawn_sync|load_contents|replace_contents|file_get_contents|file_set_contents|file_test|query_exists|query_info|enumerate_children|next_file|communicate_utf8|mkdir_with_parents|make_directory_with_parents)[[:space:]]*\(' "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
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

        # Offline-by-default guard: forbid unintended network APIs and download tools.
        # Note: extensions/island/services/artLoader.js uses Gio.File.new_for_uri
        # strictly behind the opt-in fetch-remote-art setting (default false) for HTTPS album art.
        if grep -E '(gi://Soup|Gio\.NetworkMonitor|Gio\.SocketClient|\bXMLHttpRequest\b|\bfetch[[:space:]]*\(|\bcurl\b|\bwget\b|\bgit[[:space:]]+(pull|fetch)\b)' "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
            echo "[ERROR] Unintended network API or download command detected ($rel):"
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi

        # Deprecated St.BoxLayout vertical: true (use orientation: Clutter.Orientation.VERTICAL)
        if grep -E '\bvertical[[:space:]]*:[[:space:]]*true\b' "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
            echo "[WARN] Deprecated St.BoxLayout 'vertical: true' detected ($rel). Use 'orientation: Clutter.Orientation.VERTICAL':"
            cat "$TMP_MATCHES"
            WARNINGS=$((WARNINGS + 1))
        fi

        # Layout-triggering .ease() properties (x, y, width, height) cause per-frame Clutter relayouts
        if find_layout_ease_calls "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
            echo "[ERROR] Layout-triggering .ease() property (x/y/width/height) detected ($rel). Use GPU-composited transforms instead:"
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi

        # Enforce unidirectional layering: services/ must not import from ui/
        if [[ "$rel" == extensions/*/services/*.js || "$rel" == tools/*/services/*.js ]]; then
            if grep -E "from[[:space:]]+['\"]\.\./ui/" "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
                echo "[ERROR] Architectural violation: services/ must not import from ui/ ($rel):"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        fi

        # Enforce unidirectional layering: ui/ must not import from services/
        if [[ "$rel" == extensions/*/ui/*.js || "$rel" == tools/*/ui/*.js ]]; then
            if grep -E "from[[:space:]]+['\"]\.\./services/" "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
                echo "[ERROR] Architectural violation: ui/ must not import from services/ ($rel):"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        fi

        # Enforce pure neutral logic/ layer: zero gi://, ui/, or services/ imports
        if [[ "$rel" == extensions/*/logic/*.js || "$rel" == tools/*/logic/*.js ]]; then
            if grep -E "from[[:space:]]+['\"](gi://|\.\./ui/|\.\./services/)" "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
                echo "[ERROR] Architectural violation: logic/ must remain pure (no gi://, ui/, or services/ imports) ($rel):"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        fi
    done < <(find "${SCAN_DIRS[@]}" -type f -name '*.js' -print0 2>/dev/null)
fi

# 2. Validate JavaScript ESM syntax across extensions/, shared/, tools/, and tests/
SYNTAX_DIRS=("${SCAN_DIRS[@]}")
[[ -d "$ROOT_DIR/tests" ]] && SYNTAX_DIRS+=("$ROOT_DIR/tests")

if [[ "${#SYNTAX_DIRS[@]}" -gt 0 ]]; then
    JS_FILES=()
    while IFS= read -r -d '' file; do
        JS_FILES+=("$file")
    done < <(find "${SYNTAX_DIRS[@]}" -type f -name '*.js' -print0 2>/dev/null | sort -z)

    if [[ "${#JS_FILES[@]}" -gt 0 ]]; then
        if command -v gjs >/dev/null 2>&1 && gjs -c "if (typeof Reflect.parse !== 'function') imports.system.exit(1);" >/dev/null 2>&1; then
            SYNTAX_RC=0
            gjs -c "
                const GLib = imports.gi.GLib;
                const decoder = new TextDecoder('utf-8');
                const rootPrefix = ARGV[0].endsWith('/') ? ARGV[0] : ARGV[0] + '/';
                let failed = 0;
                for (let i = 1; i < ARGV.length; i++) {
                    const file = ARGV[i];
                    const rel = file.startsWith(rootPrefix) ? file.slice(rootPrefix.length) : file;
                    try {
                        const [, bytes] = GLib.file_get_contents(file);
                        Reflect.parse(decoder.decode(bytes), {target: 'module', source: rel});
                    } catch (err) {
                        print('[ERROR] JavaScript syntax error (' + rel + '): ' + (err?.message ?? err));
                        failed += 1;
                    }
                }
                if (failed > 0)
                    imports.system.exit(1);
            " "$ROOT_DIR" "${JS_FILES[@]}" || SYNTAX_RC=$?
            if [[ "$SYNTAX_RC" -ne 0 ]]; then
                ERRORS=$((ERRORS + 1))
            fi
        elif command -v node >/dev/null 2>&1; then
            for file in "${JS_FILES[@]}"; do
                rel="${file#"$ROOT_DIR"/}"
                if ! node --input-type=module --check < "$file" > "$TMP_MATCHES" 2>&1; then
                    echo "[ERROR] JavaScript ESM syntax error ($rel):"
                    cat "$TMP_MATCHES"
                    ERRORS=$((ERRORS + 1))
                fi
            done
        else
            echo "[WARN] Skipping JavaScript syntax validation (neither gjs nor node is installed)."
            WARNINGS=$((WARNINGS + 1))
        fi
    fi
fi

# 2b. Validate showcase script syntax (docs/app.js)
if [[ -f "$ROOT_DIR/docs/app.js" ]]; then
    if command -v node >/dev/null 2>&1; then
        if ! node --check "$ROOT_DIR/docs/app.js" > "$TMP_MATCHES" 2>&1; then
            echo "[ERROR] JavaScript syntax error (docs/app.js):"
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi
    elif command -v gjs >/dev/null 2>&1 && gjs -c "if (typeof Reflect.parse !== 'function') imports.system.exit(1);" >/dev/null 2>&1; then
        SYNTAX_RC=0
        gjs -c "
            const GLib = imports.gi.GLib;
            const decoder = new TextDecoder('utf-8');
            try {
                const [, bytes] = GLib.file_get_contents(ARGV[0]);
                Reflect.parse(decoder.decode(bytes), {target: 'script', source: 'docs/app.js'});
            } catch (err) {
                print('[ERROR] JavaScript syntax error (docs/app.js): ' + (err?.message ?? err));
                imports.system.exit(1);
            }
        " "$ROOT_DIR/docs/app.js" || SYNTAX_RC=$?
        if [[ "$SYNTAX_RC" -ne 0 ]]; then
            ERRORS=$((ERRORS + 1))
        fi
    else
        echo "[WARN] Skipping docs/app.js syntax validation (neither node nor gjs is installed)."
        WARNINGS=$((WARNINGS + 1))
    fi
fi

# 3. Verify every tests/*.test.js file is registered in tests/runner.js
if [[ -d "$ROOT_DIR/tests" ]]; then
    RUNNER_FILE="$ROOT_DIR/tests/runner.js"
    if [[ ! -f "$RUNNER_FILE" ]]; then
        echo "[ERROR] Missing test runner: tests/runner.js"
        ERRORS=$((ERRORS + 1))
    else
        strip_js_comments "$RUNNER_FILE" > "$TMP_STRIPPED"
        while IFS= read -r -d '' test_file; do
            test_base="$(basename "$test_file")"
            escaped_base="${test_base//./\\.}"
            if ! grep -Eq "import[[:space:]].*['\"]\./${escaped_base}['\"]" "$TMP_STRIPPED"; then
                echo "[ERROR] Unregistered test suite: tests/$test_base is not imported in tests/runner.js"
                ERRORS=$((ERRORS + 1))
            fi
        done < <(find "$ROOT_DIR/tests" -maxdepth 1 -type f -name '*.test.js' -print0 2>/dev/null | sort -z)
    fi
fi

# 4. Validate metadata.json files (gjs -> jq -> python3 fallback) and check for duplicate UUIDs
declare -A SEEN_UUIDS=()
while IFS= read -r -d '' meta; do
    rel="${meta#"$ROOT_DIR"/}"
    validate_metadata_json "$meta" "$rel"

    uuid=""
    if command -v jq >/dev/null 2>&1; then
        uuid="$(jq -r '.uuid // empty' "$meta" 2>/dev/null || true)"
    elif command -v python3 >/dev/null 2>&1; then
        uuid="$(python3 -c "import json, sys; print(json.load(open(sys.argv[1], encoding='utf-8')).get('uuid', ''))" "$meta" 2>/dev/null || true)"
    else
        uuid="$(sed -nE 's/.*"uuid"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$meta" | head -n 1)"
    fi

    if [[ -n "$uuid" ]]; then
        if [[ -n "${SEEN_UUIDS[$uuid]+x}" ]]; then
            echo "[ERROR] Duplicate extension UUID \"$uuid\" found in ${SEEN_UUIDS[$uuid]} and $rel"
            ERRORS=$((ERRORS + 1))
        else
            SEEN_UUIDS["$uuid"]="$rel"
        fi
    fi
done < <(find "$ROOT_DIR/extensions" -maxdepth 2 -type f -name 'metadata.json' -print0 2>/dev/null | sort -z)

# 5. Validate GSettings XML schemas and check for duplicate schema IDs/paths
declare -A SEEN_SCHEMA_IDS=()
declare -A SEEN_SCHEMA_PATHS=()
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

        for xml_file in "$schema_dir"/*.xml; do
            [[ -f "$xml_file" ]] || continue
            xml_rel="${xml_file#"$ROOT_DIR"/}"
            schema_pairs=""
            if command -v python3 >/dev/null 2>&1; then
                schema_pairs="$(python3 -c '
import sys, xml.etree.ElementTree as ET
try:
    root = ET.parse(sys.argv[1]).getroot()
    for elem in root.iter("schema"):
        sid = elem.attrib.get("id", "")
        spath = elem.attrib.get("path", "")
        print(f"{sid}\t{spath}")
except Exception:
    sys.exit(0)
' "$xml_file" 2>/dev/null || true)"
            else
                schema_pairs="$(awk '
                    BEGIN { in_tag = 0; buf = "" }
                    {
                        line = $0
                        while (length(line) > 0) {
                            if (!in_tag) {
                                pos = index(line, "<schema")
                                if (pos == 0) break
                                line = substr(line, pos)
                                in_tag = 1
                                buf = ""
                            }
                            end_pos = index(line, ">")
                            if (end_pos == 0) {
                                buf = buf " " line
                                break
                            }
                            buf = buf " " substr(line, 1, end_pos)
                            line = substr(line, end_pos + 1)
                            in_tag = 0
                            sid = ""; spath = ""
                            if (match(buf, /id="[^"]+"/))
                                sid = substr(buf, RSTART + 4, RLENGTH - 5)
                            if (match(buf, /path="[^"]+"/))
                                spath = substr(buf, RSTART + 6, RLENGTH - 7)
                            if (sid != "" || spath != "")
                                printf "%s\t%s\n", sid, spath
                        }
                    }' "$xml_file")"
            fi

            while IFS=$'\t' read -r sid spath; do
                if [[ -n "$sid" ]]; then
                    if [[ -n "${SEEN_SCHEMA_IDS[$sid]+x}" ]]; then
                        echo "[ERROR] Duplicate GSettings schema ID \"$sid\" found in ${SEEN_SCHEMA_IDS[$sid]} and $xml_rel"
                        ERRORS=$((ERRORS + 1))
                    else
                        SEEN_SCHEMA_IDS["$sid"]="$xml_rel"
                    fi
                fi
                if [[ -n "$spath" ]]; then
                    if [[ -n "${SEEN_SCHEMA_PATHS[$spath]+x}" ]]; then
                        echo "[ERROR] Duplicate GSettings schema path \"$spath\" found in ${SEEN_SCHEMA_PATHS[$spath]} and $xml_rel"
                        ERRORS=$((ERRORS + 1))
                    else
                        SEEN_SCHEMA_PATHS["$spath"]="$xml_rel"
                    fi
                fi
            done <<< "$schema_pairs"
        done
    fi
done < <(find "$ROOT_DIR/extensions" -type d -name 'schemas' -print0 2>/dev/null | sort -z)

# 6. Validate extension stylesheet.css files (balanced braces, closed comments, .nomon-<slug>- prefix scoping)
while IFS= read -r -d '' css_file; do
    css_rel="${css_file#"$ROOT_DIR"/}"
    ext_slug="$(basename "$(dirname "$css_file")")"
    if ! awk -v prefix=".nomon-${ext_slug}-" -v file_rel="$css_rel" '
        BEGIN {
            in_comment = 0
            in_str = ""
            escaped = 0
            depth = 0
            sel_buf = ""
            bad = 0
        }
        {
            line = $0
            n = length(line)
            i = 1
            while (i <= n) {
                c = substr(line, i, 1)
                next_c = (i < n) ? substr(line, i + 1, 1) : ""

                if (in_comment) {
                    if (c == "*" && next_c == "/") {
                        in_comment = 0
                        i += 2
                    } else {
                        i += 1
                    }
                    continue
                }

                if (in_str != "") {
                    if (escaped) {
                        escaped = 0
                    } else if (c == "\\") {
                        escaped = 1
                    } else if (c == in_str) {
                        in_str = ""
                    }
                    if (depth == 0) sel_buf = sel_buf c
                    i += 1
                    continue
                }

                if (c == "/" && next_c == "*") {
                    in_comment = 1
                    i += 2
                    continue
                }

                if (c == "\"" || c == "\x27") {
                    in_str = c
                    if (depth == 0) sel_buf = sel_buf c
                    i += 1
                    continue
                }

                if (c == "{") {
                    if (depth == 0) {
                        gsub(/^[[:space:]]+|[[:space:]]+$/, "", sel_buf)
                        if (sel_buf != "" && substr(sel_buf, 1, 1) != "@") {
                            cnt = split(sel_buf, parts, ",")
                            for (k = 1; k <= cnt; k++) {
                                s = parts[k]
                                gsub(/^[[:space:]]+|[[:space:]]+$/, "", s)
                                if (s != "" && index(s, prefix) == 0) {
                                    printf "[ERROR] Unscoped CSS selector in %s (expected %s prefix): %s\n", file_rel, prefix, s
                                    bad = 1
                                }
                            }
                        }
                        sel_buf = ""
                    }
                    depth += 1
                } else if (c == "}") {
                    depth -= 1
                    if (depth < 0) {
                        printf "[ERROR] Unbalanced closing brace in %s at line %d\n", file_rel, NR
                        bad = 1
                        depth = 0
                    }
                } else if (c == ";" && depth == 0) {
                    sel_buf = ""
                } else if (depth == 0) {
                    sel_buf = sel_buf c
                }

                i += 1
            }
            if (depth == 0) sel_buf = sel_buf " "
        }
        END {
            if (in_comment) {
                printf "[ERROR] Unclosed CSS block comment in %s\n", file_rel
                bad = 1
            }
            if (depth != 0) {
                printf "[ERROR] Unbalanced CSS braces in %s (remaining depth: %d)\n", file_rel, depth
                bad = 1
            }
            exit (bad ? 1 : 0)
        }' "$css_file"; then
        ERRORS=$((ERRORS + 1))
    fi
done < <(find "$ROOT_DIR/extensions" -maxdepth 2 -type f -name 'stylesheet.css' -print0 2>/dev/null | sort -z)

# 7. Validate changelog automation scripts and docs/updates.json schema/OPSEC rules
if [[ -f "$ROOT_DIR/scripts/update-changelog.mjs" ]]; then
    if command -v node >/dev/null 2>&1; then
        for mjs_file in "$ROOT_DIR"/scripts/*.mjs; do
            [[ -f "$mjs_file" ]] || continue
            mjs_rel="${mjs_file#"$ROOT_DIR"/}"
            if ! node --check "$mjs_file" > "$TMP_MATCHES" 2>&1; then
                echo "[ERROR] JavaScript ESM syntax error ($mjs_rel):"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        done
        if [[ -f "$ROOT_DIR/docs/updates.json" ]]; then
            if ! node "$ROOT_DIR/scripts/update-changelog.mjs" --validate "$ROOT_DIR/docs/updates.json" > "$TMP_MATCHES" 2>&1; then
                echo "[ERROR] Changelog validation failed (docs/updates.json):"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        fi
    else
        echo "[WARN] Skipping docs/updates.json validation (node is not installed)."
        WARNINGS=$((WARNINGS + 1))
    fi
fi

# 8. Validate docs/ website security (CSP, noopener), OPSEC hygiene, and shell-version parity
if [[ -f "$ROOT_DIR/docs/index.html" ]]; then
    if command -v node >/dev/null 2>&1; then
        if ! node -e '
            const fs = require("node:fs");
            const path = require("node:path");

            const rootDir = process.argv[1];
            const errors = [];

            const indexPath = path.join(rootDir, "docs", "index.html");
            const indexHtml = fs.readFileSync(indexPath, "utf8");

            // 8a. Require Content-Security-Policy meta tag
            const metaTags = indexHtml.match(/<meta\b[^>]*>/gi) || [];
            const hasCspMeta = metaTags.some(tag =>
                /\bhttp-equiv\s*=\s*(?:"Content-Security-Policy"|\x27Content-Security-Policy\x27)/i.test(tag) &&
                /\bcontent\s*=\s*(?:"[^"]+"|\x27[^\x27]+\x27)/i.test(tag)
            );
            if (!hasCspMeta) {
                errors.push("docs/index.html is missing a <meta http-equiv=\"Content-Security-Policy\" content=\"...\"> tag.");
            }

            // 8b. Require rel="... noopener ..." on all target="_blank" links
            const anchorTags = indexHtml.match(/<a\b[^>]*>/gi) || [];
            for (const tag of anchorTags) {
                if (/\btarget\s*=\s*(?:"_blank"|\x27_blank\x27)/i.test(tag)) {
                    const relMatch = tag.match(/\brel\s*=\s*(?:"([^"]*)"|\x27([^\x27]*)\x27)/i);
                    const relTokens = (relMatch ? (relMatch[1] ?? relMatch[2] ?? "") : "")
                        .toLowerCase()
                        .split(/\s+/)
                        .filter(Boolean);
                    if (!relTokens.includes("noopener")) {
                        errors.push(`docs/index.html has target="_blank" link without rel="noopener": ${tag}`);
                    }
                }
            }

            // 8c. Scan docs/ files for OPSEC-forbidden terms, secrets, local paths, and prohibited words
            const opsecRules = [
                {
                    name: "local absolute filesystem path",
                    pattern: /(?:^|[\s(`"\x27])(?:\/(?:home|tmp|Users|var|etc|root|app|opt|mnt)\/|[A-Za-z]:\\)/,
                },
                {
                    name: "GitHub token",
                    pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
                },
                {
                    name: "cloud or API secret",
                    pattern: /\b(?:AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/,
                },
                {
                    name: "private key block",
                    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
                },
                {
                    name: "bearer credential",
                    pattern: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/,
                },
                {
                    name: "internal automation or session term",
                    pattern: /\b(?:stitch|devbox|jules|sandbox|subagent|harness|xvfb|dbus-run-session|github_token|workflow_dispatch|jm\d+-[0-9a-f]{6,})\b/i,
                },
                {
                    name: "prohibited word",
                    pattern: /\b(?:g\x6fd|tanr[i\u0131])\b/i,
                },
            ];

            for (const relDoc of ["docs/index.html", "docs/app.js", "docs/styles.css", "docs/updates.json"]) {
                const fullPath = path.join(rootDir, relDoc);
                if (!fs.existsSync(fullPath))
                    continue;
                const content = fs.readFileSync(fullPath, "utf8");
                for (const rule of opsecRules) {
                    const m = rule.pattern.exec(content);
                    if (m) {
                        errors.push(`OPSEC violation (${rule.name}) in ${relDoc}: ${m[0].trim()}`);
                    }
                }
            }

            // 8d. Verify shell-version parity between extensions/*/metadata.json and docs/index.html
            const extRoot = path.join(rootDir, "extensions");
            const declaredVersions = new Set();
            if (fs.existsSync(extRoot)) {
                for (const entry of fs.readdirSync(extRoot, {withFileTypes: true})) {
                    if (!entry.isDirectory())
                        continue;
                    const metaPath = path.join(extRoot, entry.name, "metadata.json");
                    if (!fs.existsSync(metaPath))
                        continue;
                    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
                    if (Array.isArray(meta["shell-version"])) {
                        for (const v of meta["shell-version"])
                            declaredVersions.add(String(v));
                    }
                }
            }

            if (declaredVersions.size > 0) {
                const sorted = Array.from(declaredVersions).sort((a, b) => Number(a) - Number(b));
                const minVer = sorted[0];
                const maxVer = sorted[sorted.length - 1];
                const rangePattern = sorted.length > 1
                    ? new RegExp(`GNOME\\s+Shell\\s+${minVer}\\s*(?:[\u2013\u2014-]|or|and)\\s*${maxVer}`, "i")
                    : new RegExp(`GNOME\\s+Shell\\s+${minVer}\\b`, "i");
                if (!rangePattern.test(indexHtml)) {
                    errors.push(`Shell-version parity mismatch: extensions declare [${sorted.join(", ")}] but docs/index.html does not advertise GNOME Shell ${minVer}${sorted.length > 1 ? "\u2013" + maxVer : ""}.`);
                }

                // Also ensure no unsupported GNOME Shell version is advertised in docs/index.html
                const shellMentions = indexHtml.matchAll(/GNOME\s+Shell\s+(\d+)(?:\s*(?:[\u2013\u2014-]|or|and)\s*(\d+))?/gi);
                for (const m of shellMentions) {
                    const v1 = m[1];
                    const v2 = m[2];
                    if (v1 && !declaredVersions.has(v1))
                        errors.push(`Shell-version parity mismatch: docs/index.html mentions GNOME Shell ${v1}, not in extensions/*/metadata.json [${sorted.join(", ")}].`);
                    if (v2 && !declaredVersions.has(v2))
                        errors.push(`Shell-version parity mismatch: docs/index.html mentions GNOME Shell ${v2}, not in extensions/*/metadata.json [${sorted.join(", ")}].`);
                }
            }

            if (errors.length > 0) {
                for (const err of errors)
                    console.error("[ERROR] " + err);
                process.exit(1);
            }
        ' "$ROOT_DIR" > "$TMP_MATCHES" 2>&1; then
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi
    else
        echo "[WARN] Skipping docs/ security and parity checks (node is not installed)."
        WARNINGS=$((WARNINGS + 1))
    fi
fi

if [[ "$ERRORS" -gt 0 ]]; then
    echo "==> Found $ERRORS error(s) and $WARNINGS warning(s)."
    exit 1
fi

if [[ "$WARNINGS" -gt 0 ]]; then
    echo "==> All checks passed with $WARNINGS warning(s)!"
else
    echo "==> All checks passed!"
fi
