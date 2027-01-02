#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STRICT=0
ERRORS=0
WARNINGS=0

while [[ $# -gt 0 ]]; do
    case "$1" in
        --strict)
            STRICT=1
            shift
            ;;
        -h|--help)
            cat <<'EOF'
Usage: ./scripts/check.sh [--strict]
  --strict  Fail with non-zero exit code if any required tool
            (node, python3, shellcheck, gjs, glib-compile-schemas) is missing.
EOF
            exit 0
            ;;
        *)
            echo "[ERROR] Unknown option: $1" >&2
            exit 1
            ;;
    esac
done

missing_tool_issue() {
    local msg="$1"
    if [[ "$STRICT" -eq 1 ]]; then
        echo "[ERROR] $msg"
        ERRORS=$((ERRORS + 1))
    else
        echo "[WARN] $msg"
        WARNINGS=$((WARNINGS + 1))
    fi
}

TMP_STRIPPED="$(mktemp /tmp/nomon_stripped.XXXXXX)"
TMP_MATCHES="$(mktemp /tmp/nomon_lint.XXXXXX)"
TMP_PY_DIR=""
cleanup_check_tmp() {
    rm -f -- "$TMP_STRIPPED" "$TMP_MATCHES"
    if [[ -n "${TMP_PY_DIR:-}" && -d "$TMP_PY_DIR" ]]; then
        rm -rf -- "$TMP_PY_DIR"
    fi
}
trap cleanup_check_tmp EXIT

# Strips // and /* ... */ comments from JS while preserving string literals,
# template literals (including nested ${...}), regex literals (including [...] classes),
# and 1-based line numbers (output format: "<line>:<code-without-comments>").
strip_js_comments() {
    awk '
    function is_ident_char(ch) {
        return (ch ~ /[A-Za-z0-9_$]/)
    }
    function can_start_regex(sig, word) {
        if (sig == "" || sig ~ /[(\[{,;:=!&|?+\-*%^~<>]/)
            return 1
        if (sig == "W" && (word == "return" || word == "case" || word == "throw" || word == "in" || word == "of" || word == "typeof" || word == "void" || word == "delete" || word == "new" || word == "yield" || word == "await" || word == "else" || word == "do"))
            return 1
        return 0
    }
    BEGIN {
        in_block = 0
        in_str = ""
        in_regex = 0
        in_regex_class = 0
        escaped = 0
        tmpl_depth = 0
        prev_sig = ""
        prev_word = ""
        cur_word = ""
    }
    {
        line = $0
        n = length(line)
        out = ""
        i = 1
        # Non-template strings and regex literals do not span unescaped newlines
        if (in_str == "\"" || in_str == "\x27") {
            in_str = ""
            escaped = 0
        }
        if (in_regex) {
            in_regex = 0
            in_regex_class = 0
            escaped = 0
        }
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

            if (in_regex) {
                out = out c
                if (escaped) {
                    escaped = 0
                } else if (c == "\\") {
                    escaped = 1
                } else if (c == "[" && !in_regex_class) {
                    in_regex_class = 1
                } else if (c == "]" && in_regex_class) {
                    in_regex_class = 0
                } else if (c == "/" && !in_regex_class) {
                    in_regex = 0
                    prev_sig = ")"
                    prev_word = ""
                }
                i += 1
                continue
            }

            if (in_str != "") {
                out = out c
                if (escaped) {
                    escaped = 0
                } else if (c == "\\") {
                    escaped = 1
                } else if (in_str == "`" && c == "$" && next_c == "{") {
                    out = out "{"
                    tmpl_depth += 1
                    tmpl_brace[tmpl_depth] = 1
                    in_str = ""
                    prev_sig = "{"
                    prev_word = ""
                    cur_word = ""
                    i += 2
                    continue
                } else if (c == in_str) {
                    in_str = ""
                    prev_sig = ")"
                    prev_word = ""
                }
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

            if (c == "\"" || c == "\x27" || c == "`") {
                in_str = c
                out = out c
                cur_word = ""
                i += 1
                continue
            }

            if (c == "/" && can_start_regex(prev_sig, prev_word)) {
                in_regex = 1
                in_regex_class = 0
                out = out c
                cur_word = ""
                i += 1
                continue
            }

            if (tmpl_depth > 0) {
                if (c == "{") {
                    tmpl_brace[tmpl_depth] += 1
                } else if (c == "}") {
                    tmpl_brace[tmpl_depth] -= 1
                    if (tmpl_brace[tmpl_depth] == 0) {
                        tmpl_depth -= 1
                        in_str = "`"
                        out = out c
                        cur_word = ""
                        i += 1
                        continue
                    }
                }
            }

            if (is_ident_char(c)) {
                cur_word = cur_word c
                prev_sig = "W"
                prev_word = cur_word
            } else if (c ~ /[[:space:]]/) {
                cur_word = ""
            } else {
                cur_word = ""
                prev_sig = c
                prev_word = ""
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
        if ! python3 -I -c "import json, sys; m = json.load(open(sys.argv[1], encoding='utf-8')); sv = m.get('shell-version'); assert isinstance(m.get('uuid'), str) and m['uuid'] and isinstance(m.get('name'), str) and m['name'] and isinstance(sv, list) and len(sv) > 0 and all(isinstance(v, str) and v for v in sv) and '50' in sv and '51' in sv" "$meta" 2>/dev/null; then
            echo "[ERROR] Invalid metadata.json (must declare uuid, name, and shell-version including \"50\" and \"51\"): $rel"
            ERRORS=$((ERRORS + 1))
        fi
    else
        missing_tool_issue "Skipping metadata.json validation (neither gjs, jq, nor python3 is installed): $rel"
    fi
}

echo "==> Running static quality and compatibility checks..."

if [[ "$STRICT" -eq 1 ]]; then
    for req_tool in node python3 shellcheck gjs glib-compile-schemas; do
        if ! command -v "$req_tool" >/dev/null 2>&1; then
            echo "[ERROR] Required tool missing in --strict mode: $req_tool"
            ERRORS=$((ERRORS + 1))
        fi
    done
fi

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
        if grep -E '\.prototype\.[A-Za-z0-9_]+[[:space:]]*=([^=]|$)' "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
            echo "[ERROR] Direct prototype monkey-patch detected ($rel). Use InjectionManager:"
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi

        # Gate 1: Offline-by-default guard: forbid unintended network APIs and download tools.
        if grep -E '(Gio\.NetworkMonitor|Gio\.SocketClient|\bXMLHttpRequest\b|\bfetch[[:space:]]*\(|\bcurl\b|\bwget\b|\bgit[[:space:]]+(pull|fetch)\b)' "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
            echo "[ERROR] Unintended network API or download command detected ($rel):"
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi

        # gi://Soup?version=3.0 is allowed only in audited opt-in remote art loader:
        # - extensions/island/services/artLoader.js (strictly behind opt-in fetch-remote-art, default false)
        if [[ "$rel" == "extensions/island/services/artLoader.js" ]]; then
            if sed -E "s|['\"]gi://Soup\?version=3\.0['\"]||g" "$TMP_STRIPPED" | grep -E 'gi://Soup' > "$TMP_MATCHES" 2>/dev/null; then
                echo "[ERROR] Unallowlisted Soup import detected ($rel). Only gi://Soup?version=3.0 is allowed:"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        else
            if grep -E 'gi://Soup' "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
                echo "[ERROR] Unintended network API or download command detected ($rel):"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        fi

        # Gio.File.new_for_uri is allowed only in audited files:
        # - extensions/island/services/artLoader.js (strictly behind opt-in fetch-remote-art, default false)
        # - tools/manager.js (local file:// import.meta.url path resolution)
        if [[ "$rel" != "extensions/island/services/artLoader.js" && "$rel" != "tools/manager.js" ]]; then
            if grep -E 'Gio\.File\.new_for_uri[[:space:]]*\(' "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
                echo "[ERROR] Unallowlisted Gio.File.new_for_uri() detected ($rel). Use Gio.File.new_for_path() or document in offline allowlist:"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        fi

        # Gate 4 (subprocess): Forbid shell-invocation patterns susceptible to command injection
        if grep -E "((^|[^A-Za-z0-9_./-])(/(usr/)?bin/)?(sh|bash|dash|zsh)([[:space:]]+-[A-Za-z0-9-]+)*[[:space:]]+-[A-Za-z]*c\b|['\"]((/usr)?/bin/)?(sh|bash|dash|zsh)['\"]([[:space:]]*,[[:space:]]*['\"]-[A-Za-z0-9-]+['\"])*[[:space:]]*,[[:space:]]*['\"]-[A-Za-z]*c['\"]|\bGLib\.spawn_command_line_async[[:space:]]*\()" "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
            echo "[ERROR] Shell subprocess invocation ('sh/bash/dash/zsh -c' or GLib.spawn_command_line_async) detected ($rel). Pass explicit argv arrays instead:"
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi

        # Removed in GNOME 50/51: St.BoxLayout vertical: true (use orientation: Clutter.Orientation.VERTICAL)
        if grep -E '\bvertical[[:space:]]*:[[:space:]]*true\b' "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
            echo "[ERROR] Removed St.BoxLayout 'vertical: true' detected ($rel). Use 'orientation: Clutter.Orientation.VERTICAL':"
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi

        # Removed in GNOME 50/51: Clutter.Point / Vertex / Rect / Size (use actor.set_pivot_point(x, y) or Graphene types)
        if grep -E '\bClutter\.(Point|Vertex|Rect|Size)\b' "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
            echo "[ERROR] Removed Clutter geometry type detected ($rel). Use actor.set_pivot_point(x, y) or Graphene types:"
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi

        # Layout-triggering .ease() properties (x, y, width, height) cause per-frame Clutter relayouts
        if find_layout_ease_calls "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
            echo "[ERROR] Layout-triggering .ease() property (x/y/width/height) detected ($rel). Use GPU-composited transforms instead:"
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi

        # Enforce unidirectional layering: services/ must not import from ui/
        if [[ "$rel" == extensions/*/services/*.js || "$rel" == tools/*/services/*.js ]]; then
            if grep -E "from[[:space:]]+['\"](\.\./)+ui/" "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
                echo "[ERROR] Architectural violation: services/ must not import from ui/ ($rel):"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        fi

        # Enforce unidirectional layering: ui/ must not import from services/
        if [[ "$rel" == extensions/*/ui/*.js || "$rel" == tools/*/ui/*.js ]]; then
            if grep -E "from[[:space:]]+['\"](\.\./)+services/" "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
                echo "[ERROR] Architectural violation: ui/ must not import from services/ ($rel):"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        fi

        # Enforce pure neutral logic layer: zero gi://, resource:///, ui/, or services/ imports
        if [[ "$rel" == extensions/*/logic/*.js || "$rel" == tools/*/logic/*.js || "$rel" == shared/*Logic.js || "$rel" == shared/*/*Logic.js ]]; then
            if grep -E "from[[:space:]]+['\"](gi://|resource:///|(\.\./)+ui/|(\.\./)+services/)" "$TMP_STRIPPED" > "$TMP_MATCHES" 2>/dev/null; then
                echo "[ERROR] Architectural violation: pure logic module must not import gi://, resource:///, ui/, or services/ ($rel):"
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
            SYNTAX_RC=0
            node --no-warnings --experimental-vm-modules -e '
                const fs = require("node:fs");
                const vm = require("node:vm");
                const rootPrefix = process.argv[1].endsWith("/") ? process.argv[1] : process.argv[1] + "/";
                let failed = 0;
                for (let i = 2; i < process.argv.length; i++) {
                    const file = process.argv[i];
                    const rel = file.startsWith(rootPrefix) ? file.slice(rootPrefix.length) : file;
                    try {
                        const code = fs.readFileSync(file, "utf8");
                        new vm.SourceTextModule(code, {identifier: rel});
                    } catch (err) {
                        console.error(`[ERROR] JavaScript ESM syntax error (${rel}): ${err?.message ?? err}`);
                        failed += 1;
                    }
                }
                if (failed > 0)
                    process.exit(1);
            ' "$ROOT_DIR" "${JS_FILES[@]}" || SYNTAX_RC=$?
            if [[ "$SYNTAX_RC" -ne 0 ]]; then
                ERRORS=$((ERRORS + 1))
            fi
        else
            missing_tool_issue "Skipping JavaScript syntax validation (neither gjs nor node is installed)."
        fi
    fi
fi

# 2b. Validate showcase script ESM syntax (docs/app.js is loaded with type="module")
if [[ -f "$ROOT_DIR/docs/app.js" ]]; then
    if command -v node >/dev/null 2>&1; then
        if ! node --input-type=module --check < "$ROOT_DIR/docs/app.js" > "$TMP_MATCHES" 2>&1; then
            echo "[ERROR] JavaScript ESM syntax error (docs/app.js):"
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
                Reflect.parse(decoder.decode(bytes), {target: 'module', source: 'docs/app.js'});
            } catch (err) {
                print('[ERROR] JavaScript ESM syntax error (docs/app.js): ' + (err?.message ?? err));
                imports.system.exit(1);
            }
        " "$ROOT_DIR/docs/app.js" || SYNTAX_RC=$?
        if [[ "$SYNTAX_RC" -ne 0 ]]; then
            ERRORS=$((ERRORS + 1))
        fi
    else
        missing_tool_issue "Skipping docs/app.js syntax validation (neither node nor gjs is installed)."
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
declare -A DECLARED_EXT_SCHEMAS=()
declare -A DECLARED_EXT_DOMAINS=()
while IFS= read -r -d '' meta; do
    rel="${meta#"$ROOT_DIR"/}"
    ext_slug="$(basename "$(dirname "$meta")")"
    validate_metadata_json "$meta" "$rel"

    uuid=""
    settings_schema=""
    gettext_domain=""
    if command -v jq >/dev/null 2>&1; then
        uuid="$(jq -r '.uuid // empty' "$meta" 2>/dev/null || true)"
        settings_schema="$(jq -r '."settings-schema" // empty' "$meta" 2>/dev/null || true)"
        gettext_domain="$(jq -r '."gettext-domain" // empty' "$meta" 2>/dev/null || true)"
    elif command -v python3 >/dev/null 2>&1; then
        uuid="$(python3 -I -c "import json, sys; print(json.load(open(sys.argv[1], encoding='utf-8')).get('uuid', ''))" "$meta" 2>/dev/null || true)"
        settings_schema="$(python3 -I -c "import json, sys; print(json.load(open(sys.argv[1], encoding='utf-8')).get('settings-schema', ''))" "$meta" 2>/dev/null || true)"
        gettext_domain="$(python3 -I -c "import json, sys; print(json.load(open(sys.argv[1], encoding='utf-8')).get('gettext-domain', ''))" "$meta" 2>/dev/null || true)"
    else
        uuid="$(sed -nE 's/.*"uuid"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$meta" | head -n 1)"
        settings_schema="$(sed -nE 's/.*"settings-schema"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$meta" | head -n 1)"
        gettext_domain="$(sed -nE 's/.*"gettext-domain"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$meta" | head -n 1)"
    fi

    if [[ -n "$settings_schema" ]]; then
        DECLARED_EXT_SCHEMAS["$ext_slug"]="$settings_schema"
    fi

    if [[ -n "$gettext_domain" ]]; then
        if [[ "$gettext_domain" == *".."* || "$gettext_domain" == *"/"* || ! "$gettext_domain" =~ ^[A-Za-z0-9._-]+$ ]]; then
            echo "[ERROR] Invalid gettext-domain \"$gettext_domain\" in $rel"
            ERRORS=$((ERRORS + 1))
        else
            DECLARED_EXT_DOMAINS["$ext_slug"]="$gettext_domain"
        fi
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

# 5. Validate GSettings XML schemas, check for duplicate schema IDs/paths, and cross-check metadata settings-schema & gettext-domain
declare -A SEEN_SCHEMA_IDS=()
declare -A SEEN_SCHEMA_PATHS=()
declare -A EXT_SCHEMA_IDS=()
declare -A EXT_HAS_SCHEMAS=()
declare -A EXT_SCHEMA_DOMAINS=()
while IFS= read -r -d '' schema_dir; do
    ext_slug="$(basename "$(dirname "$schema_dir")")"
    if compgen -G "$schema_dir/*.xml" > /dev/null; then
        EXT_HAS_SCHEMAS["$ext_slug"]=1
        if command -v glib-compile-schemas >/dev/null 2>&1; then
            if ! glib-compile-schemas --strict --dry-run "$schema_dir" > "$TMP_MATCHES" 2>&1; then
                echo "[ERROR] Invalid GSettings schema: ${schema_dir#"$ROOT_DIR"/}"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        else
            missing_tool_issue "Skipping GSettings schema validation (glib-compile-schemas not installed): ${schema_dir#"$ROOT_DIR"/}"
        fi

        for xml_file in "$schema_dir"/*.xml; do
            [[ -f "$xml_file" ]] || continue
            xml_rel="${xml_file#"$ROOT_DIR"/}"
            schema_pairs=""
            if command -v python3 >/dev/null 2>&1; then
                schema_pairs="$(python3 -I -c '
import sys, xml.etree.ElementTree as ET
try:
    root = ET.parse(sys.argv[1]).getroot()
    root_domain = root.attrib.get("gettext-domain", "")
    for elem in root.iter("schema"):
        sid = elem.attrib.get("id", "")
        spath = elem.attrib.get("path", "")
        sdom = elem.attrib.get("gettext-domain", root_domain)
        print(f"{sid}\t{spath}\t{sdom}")
except Exception:
    sys.exit(0)
' "$xml_file" 2>/dev/null || true)"
            else
                schema_pairs="$(awk '
                    BEGIN { in_tag = 0; tag_type = ""; buf = ""; root_dom = "" }
                    {
                        line = $0
                        while (length(line) > 0) {
                            if (!in_tag) {
                                pos_sl = index(line, "<schemalist")
                                pos_sc = index(line, "<schema")
                                if (pos_sl > 0 && (pos_sc == 0 || pos_sl <= pos_sc)) {
                                    line = substr(line, pos_sl)
                                    in_tag = 1
                                    tag_type = "schemalist"
                                    buf = ""
                                } else if (pos_sc > 0) {
                                    line = substr(line, pos_sc)
                                    in_tag = 1
                                    tag_type = "schema"
                                    buf = ""
                                } else {
                                    break
                                }
                            }
                            end_pos = index(line, ">")
                            if (end_pos == 0) {
                                buf = buf " " line
                                break
                            }
                            buf = buf " " substr(line, 1, end_pos)
                            line = substr(line, end_pos + 1)
                            in_tag = 0
                            if (tag_type == "schemalist") {
                                if (match(buf, /gettext-domain="[^"]+"/))
                                    root_dom = substr(buf, RSTART + 16, RLENGTH - 17)
                            } else {
                                sid = ""; spath = ""; sdom = root_dom
                                if (match(buf, /id="[^"]+"/))
                                    sid = substr(buf, RSTART + 4, RLENGTH - 5)
                                if (match(buf, /path="[^"]+"/))
                                    spath = substr(buf, RSTART + 6, RLENGTH - 7)
                                if (match(buf, /gettext-domain="[^"]+"/))
                                    sdom = substr(buf, RSTART + 16, RLENGTH - 17)
                                if (sid != "" || spath != "" || sdom != "")
                                    printf "%s\t%s\t%s\n", sid, spath, sdom
                            }
                        }
                    }' "$xml_file")"
            fi

            while IFS=$'\t' read -r sid spath sdom; do
                if [[ -n "$sid" ]]; then
                    EXT_SCHEMA_IDS["${ext_slug}::${sid}"]="$xml_rel"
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
                if [[ -n "$sdom" ]]; then
                    if [[ -n "${EXT_SCHEMA_DOMAINS[$ext_slug]+x}" && "${EXT_SCHEMA_DOMAINS[$ext_slug]}" != "$sdom" ]]; then
                        echo "[ERROR] Conflicting GSettings gettext-domain values in $xml_rel: \"${EXT_SCHEMA_DOMAINS[$ext_slug]}\" vs \"$sdom\""
                        ERRORS=$((ERRORS + 1))
                    else
                        EXT_SCHEMA_DOMAINS["$ext_slug"]="$sdom"
                    fi
                fi
            done <<< "$schema_pairs"
        done
    fi
done < <(find "$ROOT_DIR/extensions" -type d -name 'schemas' -print0 2>/dev/null | sort -z)

for ext_slug in "${!DECLARED_EXT_SCHEMAS[@]}"; do
    declared_sid="${DECLARED_EXT_SCHEMAS[$ext_slug]}"
    if [[ -z "${EXT_SCHEMA_IDS[${ext_slug}::${declared_sid}]+x}" ]]; then
        echo "[ERROR] metadata.json settings-schema mismatch: extensions/$ext_slug/metadata.json declares \"$declared_sid\" which is not defined in extensions/$ext_slug/schemas/*.xml"
        ERRORS=$((ERRORS + 1))
    fi
done

for ext_slug in "${!DECLARED_EXT_DOMAINS[@]}"; do
    declared_dom="${DECLARED_EXT_DOMAINS[$ext_slug]}"
    if [[ -n "${EXT_HAS_SCHEMAS[$ext_slug]+x}" ]]; then
        schema_dom="${EXT_SCHEMA_DOMAINS[$ext_slug]:-}"
        if [[ "$schema_dom" != "$declared_dom" ]]; then
            echo "[ERROR] gettext-domain mismatch: extensions/$ext_slug/metadata.json declares \"$declared_dom\" but extensions/$ext_slug/schemas/*.xml declares \"${schema_dom:-<none>}\""
            ERRORS=$((ERRORS + 1))
        fi
    fi
done

for ext_slug in "${!EXT_SCHEMA_DOMAINS[@]}"; do
    schema_dom="${EXT_SCHEMA_DOMAINS[$ext_slug]}"
    if [[ -z "${DECLARED_EXT_DOMAINS[$ext_slug]+x}" ]]; then
        echo "[ERROR] gettext-domain mismatch: extensions/$ext_slug/schemas/*.xml declares \"$schema_dom\" but extensions/$ext_slug/metadata.json does not declare \"gettext-domain\""
        ERRORS=$((ERRORS + 1))
    fi
done

# 5b. Validate gettext translation catalogs (extensions/*/po/*.po and tools/*/po/*.po) when present
while IFS= read -r -d '' po_dir; do
    ext_slug="$(basename "$(dirname "$po_dir")")"
    if compgen -G "$po_dir/*.po" > /dev/null; then
        if [[ -z "${DECLARED_EXT_DOMAINS[$ext_slug]+x}" ]]; then
            echo "[ERROR] Translation catalogs present in extensions/$ext_slug/po/ but extensions/$ext_slug/metadata.json does not declare \"gettext-domain\""
            ERRORS=$((ERRORS + 1))
        fi
        if command -v msgfmt >/dev/null 2>&1; then
            for po_file in "$po_dir"/*.po; do
                [[ -f "$po_file" ]] || continue
                po_rel="${po_file#"$ROOT_DIR"/}"
                if ! msgfmt --check --output-file=/dev/null -- "$po_file" > "$TMP_MATCHES" 2>&1; then
                    echo "[ERROR] Invalid gettext catalog ($po_rel):"
                    cat "$TMP_MATCHES"
                    ERRORS=$((ERRORS + 1))
                fi
            done
        else
            missing_tool_issue "Skipping gettext catalog validation (msgfmt is not installed): ${po_dir#"$ROOT_DIR"/}"
        fi
    fi
done < <(find "$ROOT_DIR/extensions" -maxdepth 2 -type d -name 'po' -print0 2>/dev/null | sort -z)

while IFS= read -r -d '' po_dir; do
    if compgen -G "$po_dir/*.po" > /dev/null; then
        if command -v msgfmt >/dev/null 2>&1; then
            for po_file in "$po_dir"/*.po; do
                [[ -f "$po_file" ]] || continue
                po_rel="${po_file#"$ROOT_DIR"/}"
                if ! msgfmt --check --output-file=/dev/null -- "$po_file" > "$TMP_MATCHES" 2>&1; then
                    echo "[ERROR] Invalid gettext catalog ($po_rel):"
                    cat "$TMP_MATCHES"
                    ERRORS=$((ERRORS + 1))
                fi
            done
        else
            missing_tool_issue "Skipping gettext catalog validation (msgfmt is not installed): ${po_dir#"$ROOT_DIR"/}"
        fi
    fi
done < <(find "$ROOT_DIR/tools" -maxdepth 2 -type d -name 'po' -print0 2>/dev/null | sort -z)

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

# 7. Validate scripts/**/*.mjs ESM syntax and docs/updates.json schema/OPSEC rules
if [[ -d "$ROOT_DIR/scripts" ]]; then
    MJS_FILES=()
    while IFS= read -r -d '' mjs_file; do
        MJS_FILES+=("$mjs_file")
    done < <(find "$ROOT_DIR/scripts" -type f -name '*.mjs' -print0 2>/dev/null | sort -z)

    if [[ "${#MJS_FILES[@]}" -gt 0 || -f "$ROOT_DIR/docs/updates.json" ]]; then
        if command -v node >/dev/null 2>&1; then
            for mjs_file in "${MJS_FILES[@]}"; do
                mjs_rel="${mjs_file#"$ROOT_DIR"/}"
                if ! node --check "$mjs_file" > "$TMP_MATCHES" 2>&1; then
                    echo "[ERROR] JavaScript ESM syntax error ($mjs_rel):"
                    cat "$TMP_MATCHES"
                    ERRORS=$((ERRORS + 1))
                fi
            done
            if [[ -f "$ROOT_DIR/scripts/update-changelog.mjs" && -f "$ROOT_DIR/docs/updates.json" ]]; then
                if ! node "$ROOT_DIR/scripts/update-changelog.mjs" --validate "$ROOT_DIR/docs/updates.json" > "$TMP_MATCHES" 2>&1; then
                    echo "[ERROR] Changelog validation failed (docs/updates.json):"
                    cat "$TMP_MATCHES"
                    ERRORS=$((ERRORS + 1))
                fi
            fi
            if [[ -f "$ROOT_DIR/scripts/update-changelog.mjs" && -f "$ROOT_DIR/docs/updates-archive.json" ]]; then
                if ! node "$ROOT_DIR/scripts/update-changelog.mjs" --validate "$ROOT_DIR/docs/updates-archive.json" > "$TMP_MATCHES" 2>&1; then
                    echo "[ERROR] Changelog archive validation failed (docs/updates-archive.json):"
                    cat "$TMP_MATCHES"
                    ERRORS=$((ERRORS + 1))
                fi
            fi
        else
            missing_tool_issue "Skipping scripts/**/*.mjs and docs/updates.json validation (node is not installed)."
        fi
    fi
fi

# 7b. Validate Bash syntax and run ShellCheck across scripts/**, extensions/**/*.sh, and .githooks/pre-commit
SH_FILES=()
for sh_search_dir in "$ROOT_DIR/scripts" "$ROOT_DIR/extensions"; do
    [[ -d "$sh_search_dir" ]] || continue
    while IFS= read -r -d '' sh_file; do
        SH_FILES+=("$sh_file")
    done < <(find "$sh_search_dir" -type f -name '*.sh' -print0 2>/dev/null | sort -z)
done
if [[ -f "$ROOT_DIR/.githooks/pre-commit" ]]; then
    SH_FILES+=("$ROOT_DIR/.githooks/pre-commit")
fi

for sh_file in "${SH_FILES[@]}"; do
    sh_rel="${sh_file#"$ROOT_DIR"/}"
    if ! bash -n "$sh_file" > "$TMP_MATCHES" 2>&1; then
        echo "[ERROR] Bash syntax error ($sh_rel):"
        cat "$TMP_MATCHES"
        ERRORS=$((ERRORS + 1))
    fi
done

if [[ "${#SH_FILES[@]}" -gt 0 ]]; then
    if command -v shellcheck >/dev/null 2>&1; then
        if ! shellcheck -S warning "${SH_FILES[@]}" > "$TMP_MATCHES" 2>&1; then
            echo "[ERROR] ShellCheck reported warnings or errors:"
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        fi
    else
        missing_tool_issue "Skipping ShellCheck static analysis (shellcheck is not installed)."
    fi
fi

# 7c. Validate Python helper syntax recursively via isolated python3 -I -m py_compile
PY_SEARCH_DIRS=()
for py_dir in "$ROOT_DIR/extensions" "$ROOT_DIR/scripts" "$ROOT_DIR/tools" "$ROOT_DIR/shared"; do
    [[ -d "$py_dir" ]] && PY_SEARCH_DIRS+=("$py_dir")
done

PY_FILES=()
if [[ "${#PY_SEARCH_DIRS[@]}" -gt 0 ]]; then
    while IFS= read -r -d '' py_file; do
        PY_FILES+=("$py_file")
    done < <(find "${PY_SEARCH_DIRS[@]}" -type f -name '*.py' ! -path '*/__pycache__/*' -print0 2>/dev/null | sort -z)
fi

if [[ "${#PY_FILES[@]}" -gt 0 ]]; then
    if command -v python3 >/dev/null 2>&1; then
        TMP_PY_DIR="$(mktemp -d /tmp/nomon_pycompile.XXXXXX)"
        for py_file in "${PY_FILES[@]}"; do
            py_rel="${py_file#"$ROOT_DIR"/}"
            py_copy="$TMP_PY_DIR/$py_rel"
            mkdir -p -- "$(dirname -- "$py_copy")"
            cp -- "$py_file" "$py_copy"
            if ! (cd "$TMP_PY_DIR" && python3 -I -m py_compile "$py_rel") > "$TMP_MATCHES" 2>&1; then
                echo "[ERROR] Python syntax error ($py_rel):"
                cat "$TMP_MATCHES"
                ERRORS=$((ERRORS + 1))
            fi
        done
    else
        missing_tool_issue "Skipping Python helper syntax validation (python3 is not installed)."
    fi
fi

# 8. Validate docs/ website security (CSP, noopener, offline assets, XSS sinks), DOM/links, OPSEC, and metadata parity
if [[ -f "$ROOT_DIR/scripts/check-docs.mjs" && -f "$ROOT_DIR/docs/index.html" ]]; then
    if command -v node >/dev/null 2>&1; then
        if ! node "$ROOT_DIR/scripts/check-docs.mjs" "$ROOT_DIR" > "$TMP_MATCHES" 2>&1; then
            cat "$TMP_MATCHES"
            ERRORS=$((ERRORS + 1))
        else
            grep -E '^\[WARN\]' "$TMP_MATCHES" || true
        fi
    else
        missing_tool_issue "Skipping docs/ security and parity checks (node is not installed)."
    fi
fi

# 9. Gate 2: Repo-wide OPSEC scan (secrets, internal tool leaks, and prohibited words across tracked files)
if command -v node >/dev/null 2>&1; then
    if ! node -e '
        const {execFileSync} = require("node:child_process");
        const fs = require("node:fs");
        const path = require("node:path");

        const rootDir = process.argv[1];
        const excludedFiles = new Set([
            "scripts/updates-logic.mjs",
            "scripts/check.sh",
            "scripts/check-docs.mjs",
            "tests/updatesChangelog.test.js",
        ]);
        const binaryExts = new Set([".png", ".jpg", ".jpeg", ".gif", ".ico", ".webp", ".woff", ".woff2", ".ttf", ".zip", ".mo", ".compiled"]);

        let files = [];
        try {
            const out = execFileSync("git", ["ls-files", "-z"], {cwd: rootDir, encoding: "utf8", maxBuffer: 16 * 1024 * 1024});
            files = out.split("\0").filter(Boolean);
        } catch {
            // Fallback when running outside a git worktree
            const walk = dir => {
                for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
                    if (entry.name === ".git" || entry.name === "dist")
                        continue;
                    const full = path.join(dir, entry.name);
                    if (entry.isDirectory())
                        walk(full);
                    else
                        files.push(path.relative(rootDir, full));
                }
            };
            walk(rootDir);
        }

        const secretRules = [
            {name: "GitHub token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/},
            {name: "cloud or API secret", pattern: /\b(?:AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/},
            {name: "private key block", pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/},
            {name: "bearer credential", pattern: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/},
        ];
        const opsecRules = [
            {name: "internal tool or session leak", pattern: /\b(?:stitch|devbox|jules|subagent|jm\d+-[0-9a-f]{6,})\b/i},
            {name: "prohibited word", pattern: /\b(?:g\x6fd|tanr[i\u0131])\b/i},
        ];

        const errors = [];
        for (const rel of files) {
            if (binaryExts.has(path.extname(rel).toLowerCase()))
                continue;
            const full = path.join(rootDir, rel);
            if (!fs.existsSync(full) || !fs.statSync(full).isFile())
                continue;
            const content = fs.readFileSync(full, "utf8");
            if (content.includes("\0"))
                continue;
            // Real secret patterns run across all tracked text files with zero file exclusions
            for (const rule of secretRules) {
                const m = rule.pattern.exec(content);
                if (m)
                    errors.push(`Repo OPSEC violation (${rule.name}) in ${rel}: ${m[0].trim()}`);
            }
            if (excludedFiles.has(rel))
                continue;
            for (const rule of opsecRules) {
                const m = rule.pattern.exec(content);
                if (m)
                    errors.push(`Repo OPSEC violation (${rule.name}) in ${rel}: ${m[0].trim()}`);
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
    missing_tool_issue "Skipping repo-wide OPSEC scan (node is not installed)."
fi

# 10. Gate 3: GitHub Actions workflow permissions, SHA pinning, run: expression safety, and checkout credential hygiene
if [[ -d "$ROOT_DIR/.github/workflows" ]]; then
    while IFS= read -r -d '' wf_file; do
        wf_rel="${wf_file#"$ROOT_DIR"/}"
        if ! grep -Eq '^[[:space:]]*permissions[[:space:]]*:' "$wf_file"; then
            echo "[ERROR] Workflow missing explicit permissions block ($wf_rel)"
            ERRORS=$((ERRORS + 1))
        fi
        if grep -Eq '^[[:space:]]*pull_request_target([[:space:]]*:|$)' "$wf_file"; then
            echo "[ERROR] Workflow uses dangerous pull_request_target trigger ($wf_rel)"
            ERRORS=$((ERRORS + 1))
        fi
        if ! awk -v wf="$wf_rel" '
            function leading_spaces(s) {
                match(s, /^[ ]*/)
                return RLENGTH
            }
            function finalize_checkout() {
                if (in_checkout) {
                    if (checkout_needs_persist_false && !checkout_has_persist_false) {
                        printf "[ERROR] Missing persist-credentials: false on actions/checkout in read-only workflow/job %s (line %d)\n", wf, checkout_line
                        bad = 1
                    }
                    in_checkout = 0
                }
            }
            BEGIN {
                bad = 0
                in_run = 0
                run_indent = 0
                in_top_perms = 0
                top_contents_write = 0
                in_jobs = 0
                job_indent = -1
                in_job_perms = 0
                job_perms_indent = -1
                job_contents_write = 0
                in_checkout = 0
                checkout_line = 0
                checkout_indent = 0
                checkout_has_persist_false = 0
                checkout_needs_persist_false = 0
            }
            {
                raw = $0
                sub(/\r$/, "", raw)
                indent = leading_spaces(raw)

                if (in_run) {
                    if (raw ~ /^[[:space:]]*$/)
                        next
                    if (indent > run_indent) {
                        if (raw ~ /\$\{\{[^}]*(github\.event(\.|\[)|github\.(head_ref|base_ref|ref_name)([^A-Za-z0-9_]|$)|inputs(\.|\[))/) {
                            printf "[ERROR] Unsafe expression interpolation in run: block in %s (line %d): pass github.event.*/github.head_ref/github.base_ref/github.ref_name/inputs.* via env: instead\n", wf, NR
                            bad = 1
                        }
                        next
                    }
                    in_run = 0
                }

                if (raw ~ /^[[:space:]]*(#.*)?$/)
                    next

                if (raw ~ /^[[:space:]]*permissions[[:space:]]*:[[:space:]]*["\x27]?write-all["\x27]?[[:space:]]*(#.*)?$/) {
                    printf "[ERROR] Overly permissive \x27permissions: write-all\x27 in %s (line %d)\n", wf, NR
                    bad = 1
                }

                if (indent == 0) {
                    finalize_checkout()
                    in_top_perms = (raw ~ /^permissions[[:space:]]*:/)
                    in_jobs = (raw ~ /^jobs[[:space:]]*:/)
                    if (in_jobs) {
                        job_indent = -1
                        in_job_perms = 0
                        job_perms_indent = -1
                        job_contents_write = 0
                    }
                } else if (in_top_perms) {
                    if (raw ~ /^[[:space:]]*contents[[:space:]]*:[[:space:]]*write([[:space:]]*(#.*)?)$/)
                        top_contents_write = 1
                } else if (in_jobs) {
                    if (job_indent == -1)
                        job_indent = indent
                    if (indent == job_indent && raw ~ /^[ ]*[A-Za-z0-9_-]+[[:space:]]*:/) {
                        finalize_checkout()
                        in_job_perms = 0
                        job_perms_indent = -1
                        job_contents_write = 0
                    } else if (indent > job_indent) {
                        if (in_job_perms && indent <= job_perms_indent)
                            in_job_perms = 0
                        if (raw ~ /^[ ]*permissions[[:space:]]*:/) {
                            in_job_perms = 1
                            job_perms_indent = indent
                        } else if (in_job_perms && raw ~ /^[[:space:]]*contents[[:space:]]*:[[:space:]]*write([[:space:]]*(#.*)?)$/) {
                            job_contents_write = 1
                        }
                    }
                }

                if (in_checkout) {
                    if (indent < checkout_indent || (indent == checkout_indent && raw ~ /^[ ]*-[[:space:]]/)) {
                        finalize_checkout()
                    } else if (raw ~ /^[[:space:]]*persist-credentials[[:space:]]*:[[:space:]]*false([[:space:]]*(#.*)?)$/) {
                        checkout_has_persist_false = 1
                    }
                }

                if (raw ~ /^[[:space:]]*(-[[:space:]]*)?uses[[:space:]]*:/) {
                    line = raw
                    sub(/^[[:space:]]*(-[[:space:]]*)?uses[[:space:]]*:[[:space:]]*/, "", line)
                    sub(/[[:space:]]*#.*$/, "", line)
                    gsub(/^["\x27]|["\x27]$/, "", line)
                    gsub(/[[:space:]]+$/, "", line)
                    if (line ~ /^docker:\/\//) {
                        if (line !~ /@sha256:[0-9a-f]{64}$/) {
                            printf "[ERROR] Unpinned Docker action in %s (line %d): %s (pin to @sha256:<64-hex-digest>)\n", wf, NR, line
                            bad = 1
                        }
                    } else if (line !~ /^\.\//) {
                        if (line !~ /@[0-9a-f]{40}$/) {
                            printf "[ERROR] Unpinned GitHub Action in %s (line %d): %s (pin to full 40-char commit SHA)\n", wf, NR, line
                            bad = 1
                        }
                    }
                    if (line ~ /^actions\/checkout(@|$)/) {
                        in_checkout = 1
                        checkout_line = NR
                        checkout_indent = indent
                        checkout_has_persist_false = 0
                        checkout_needs_persist_false = !(top_contents_write || job_contents_write)
                    }
                } else if (raw ~ /^[[:space:]]*(-[[:space:]]*)?run[[:space:]]*:[[:space:]]*[|>][+-]?[0-9]*[[:space:]]*(#.*)?$/) {
                    in_run = 1
                    run_indent = indent
                } else if (raw ~ /^[[:space:]]*(-[[:space:]]*)?run[[:space:]]*:[[:space:]]*[^|>]/) {
                    if (raw ~ /\$\{\{[^}]*(github\.event(\.|\[)|github\.(head_ref|base_ref|ref_name)([^A-Za-z0-9_]|$)|inputs(\.|\[))/) {
                        printf "[ERROR] Unsafe expression interpolation in run: block in %s (line %d): pass github.event.*/github.head_ref/github.base_ref/github.ref_name/inputs.* via env: instead\n", wf, NR
                        bad = 1
                    }
                }
            }
            END {
                finalize_checkout()
                exit (bad ? 1 : 0)
            }
        ' "$wf_file"; then
            ERRORS=$((ERRORS + 1))
        fi
    done < <(find "$ROOT_DIR/.github/workflows" -maxdepth 1 -type f \( -name '*.yml' -o -name '*.yaml' \) -print0 2>/dev/null | sort -z)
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
