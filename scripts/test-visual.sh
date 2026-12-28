#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"

ROOT_DIR="$(nomon_repo_root "${BASH_SOURCE[0]}")"
TMP_XDG_DIRS=()
ISOLATED_XDG_ROOT=""

cleanup_tmp_xdg() {
    local dir
    if [[ "${#TMP_XDG_DIRS[@]}" -gt 0 ]]; then
        for dir in "${TMP_XDG_DIRS[@]}"; do
            if [[ -n "$dir" && -d "$dir" ]]; then
                rm -rf -- "$dir"
            fi
        done
    fi
}
trap cleanup_tmp_xdg EXIT INT TERM

create_isolated_xdg_root() {
    local root
    root="$(mktemp -d /tmp/nomon-visual-xdg.XXXXXX)"
    mkdir -p -- "$root/data" "$root/config" "$root/cache" "$root/state"
    TMP_XDG_DIRS+=("$root")
    ISOLATED_XDG_ROOT="$root"
}

discover_all_slugs() {
    nomon_discover_extension_slugs "$ROOT_DIR/extensions"
}

verify_metrics_report() {
    local METRICS_FILE="$1"
    local SCENARIO_MODE="$2"
    local EXPECT_METRICS="$3"

    echo "==> Animation smoothness metrics:"
    if [[ -s "$METRICS_FILE" ]]; then
        local IS_SOFTWARE="false"
        if [[ "${LIBGL_ALWAYS_SOFTWARE:-0}" == "1" \
            || "${LIBGL_ALWAYS_SOFTWARE:-}" == "true" \
            || "${GALLIUM_DRIVER:-}" == "llvmpipe" \
            || "${GALLIUM_DRIVER:-}" == "softpipe" \
            || "${MESA_LOADER_DRIVER_OVERRIDE:-}" == "llvmpipe" \
            || "${MESA_LOADER_DRIVER_OVERRIDE:-}" == "swrast" ]]; then
            IS_SOFTWARE="true"
        fi

        local MAX_STALL_MS WARN_P95_MS MIN_FRAMES MAX_ALLOCS
        if [[ "$IS_SOFTWARE" == "true" ]]; then
            MAX_STALL_MS="${VISUAL_MAX_STALL_MS:-2000}"
            WARN_P95_MS="${VISUAL_WARN_P95_MS:-120}"
            MIN_FRAMES="${VISUAL_MIN_FRAMES:-1}"
        else
            MAX_STALL_MS="${VISUAL_MAX_STALL_MS:-500}"
            WARN_P95_MS="${VISUAL_WARN_P95_MS:-34}"
            MIN_FRAMES="${VISUAL_MIN_FRAMES:-2}"
        fi
        MAX_ALLOCS="${VISUAL_MAX_ALLOCS:-10}"

        if command -v gjs >/dev/null 2>&1; then
            local METRICS_RC=0
            gjs -c "
                const GLib = imports.gi.GLib;
                const [, bytes] = GLib.file_get_contents(ARGV[0]);
                const maxStall = Number(ARGV[1]);
                const minFrames = Number(ARGV[2]);
                const warnP95 = Number(ARGV[3]);
                const maxAllocs = Number(ARGV[4]);
                const raw = new TextDecoder().decode(bytes).trim();
                if (!raw) {
                    print('  [ERROR] Frame metrics report is empty');
                    imports.system.exit(1);
                }
                const report = JSON.parse(raw);
                if (!report || typeof report !== 'object' || Array.isArray(report)) {
                    print('  [ERROR] Frame metrics report must be a JSON object');
                    imports.system.exit(1);
                }
                const phases = Array.isArray(report.phases) ? report.phases : [];
                const isFiniteNum = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
                let bad = false;
                print('mode=' + report.mode + ' software_rendering=' + Boolean(report.softwareRendering) + ' drop_threshold_ms=' + report.dropThresholdMs);
                for (const p of phases) {
                    if (!p || typeof p !== 'object' || typeof p.phase !== 'string' || !p.phase.trim()) {
                        print('  [ERROR] Invalid or empty phase entry in frame metrics report');
                        bad = true;
                        continue;
                    }
                    const requiredNumeric = ['frameCount', 'durationMs', 'avgFrameMs', 'p95FrameMs', 'maxFrameMs', 'droppedFrames'];
                    for (const field of requiredNumeric) {
                        if (!isFiniteNum(p[field])) {
                            print('  [ERROR] Phase ' + p.phase + ' has null/empty/non-finite metric field: ' + field + '=' + String(p[field]));
                            bad = true;
                        }
                    }
                    if (p.allocationCount !== undefined && !isFiniteNum(p.allocationCount)) {
                        print('  [ERROR] Phase ' + p.phase + ' has invalid allocationCount: ' + String(p.allocationCount));
                        bad = true;
                    }
                    print('  phase=' + p.phase
                        + ' frames=' + p.frameCount
                        + ' duration_ms=' + p.durationMs
                        + ' avg_ms=' + p.avgFrameMs
                        + ' p95_ms=' + p.p95FrameMs
                        + ' max_ms=' + p.maxFrameMs
                        + ' dropped=' + p.droppedFrames
                        + ' allocs=' + p.allocationCount);
                    if (isFiniteNum(p.frameCount) && p.frameCount < minFrames) {
                        print('  [ERROR] Phase ' + p.phase + ' recorded too few frames (' + p.frameCount + ' < ' + minFrames + ')');
                        bad = true;
                    }
                    if (isFiniteNum(p.maxFrameMs) && p.maxFrameMs > maxStall) {
                        print('  [ERROR] Phase ' + p.phase + ' exceeded max frame stall threshold (' + p.maxFrameMs + 'ms > ' + maxStall + 'ms)');
                        bad = true;
                    }
                    if (isFiniteNum(p.allocationCount) && Number.isFinite(maxAllocs) && maxAllocs >= 0 && p.allocationCount > maxAllocs) {
                        print('  [ERROR] Phase ' + p.phase + ' exceeded max allocation count threshold (' + p.allocationCount + ' > ' + maxAllocs + ')');
                        bad = true;
                    }
                    if (isFiniteNum(p.p95FrameMs) && p.p95FrameMs > warnP95) {
                        print('  [WARN] Phase ' + p.phase + ' elevated p95 frame interval (' + p.p95FrameMs + 'ms > ' + warnP95 + 'ms)');
                    }
                }
                const s = report.summary || {};
                print('summary phases=' + (s.phaseCount ?? phases.length)
                    + ' total_frames=' + (s.totalFrames ?? 0)
                    + ' total_dropped=' + (s.totalDroppedFrames ?? 0)
                    + ' total_allocs=' + (s.totalAllocations ?? 0)
                    + ' worst_p95_ms=' + (s.worstP95FrameMs ?? 0)
                    + ' worst_max_ms=' + (s.worstMaxFrameMs ?? 0)
                    + ' max_stall_threshold_ms=' + maxStall
                    + ' min_frames_threshold=' + minFrames
                    + ' max_allocs_threshold=' + maxAllocs);
                if (phases.length === 0 || bad)
                    imports.system.exit(1);
            " "$METRICS_FILE" "$MAX_STALL_MS" "$MIN_FRAMES" "$WARN_P95_MS" "$MAX_ALLOCS" || METRICS_RC=$?
            if [[ "$METRICS_RC" -ne 0 ]]; then
                echo "[ERROR] Animation smoothness threshold check failed (see $METRICS_FILE)"
                return 1
            fi
        else
            cat "$METRICS_FILE"
        fi
    elif [[ "${EXPECT_METRICS:-false}" == "true" ]]; then
        echo "[ERROR] Missing animation smoothness report: $METRICS_FILE"
        return 1
    else
        echo "(smoothness metrics not collected for mode: $SCENARIO_MODE)"
    fi
    return 0
}

run_visual_test() {
    local SLUG="$1"
    nomon_validate_slug "$SLUG" || return 1

    local EXT_DIR="$ROOT_DIR/extensions/$SLUG"
    if [[ ! -f "$EXT_DIR/metadata.json" ]]; then
        nomon_log_error "extensions/$SLUG/metadata.json not found."
        return 1
    fi

    local UUID
    UUID="$(nomon_get_uuid "$EXT_DIR")"
    if [[ -z "$UUID" ]]; then
        nomon_log_error "uuid not found in extensions/$SLUG/metadata.json."
        return 1
    fi

    local OUT_DIR="$ROOT_DIR/dist/test-visual/$SLUG"
    local LOG_FILE="$OUT_DIR/gnome-shell.log"
    local STATUS_FILE="$OUT_DIR/scenario-status.env"
    local METRICS_FILE="$OUT_DIR/frame-metrics.json"

    # Resolve scenario hook: extension-local hook > scripts/visual-scenarios/<slug>.sh > generic built-in scenario
    local SCENARIO_FILE=""
    local SCENARIO_MODE=""
    if [[ -f "$EXT_DIR/test-visual-scenario.sh" ]]; then
        SCENARIO_FILE="$EXT_DIR/test-visual-scenario.sh"
        SCENARIO_MODE="$SLUG"
    elif [[ -f "$ROOT_DIR/scripts/visual-scenarios/$SLUG.sh" ]]; then
        SCENARIO_FILE="$ROOT_DIR/scripts/visual-scenarios/$SLUG.sh"
        SCENARIO_MODE="$SLUG"
    else
        SCENARIO_FILE="$ROOT_DIR/scripts/visual-scenario.sh"
        SCENARIO_MODE="generic"
    fi

    mkdir -p -- "$OUT_DIR"
    rm -f -- "$OUT_DIR"/*.png "$LOG_FILE" "$STATUS_FILE" "$METRICS_FILE"

    create_isolated_xdg_root
    local TMP_XDG_ROOT="$ISOLATED_XDG_ROOT"
    local TMP_XDG_DATA_HOME="$TMP_XDG_ROOT/data"

    NOMON_INSTALL_DIR="" XDG_DATA_HOME="$TMP_XDG_DATA_HOME" "$ROOT_DIR/scripts/build.sh" --install -- "$SLUG"

    echo "==> Running isolated headless GNOME Shell visual test for $UUID (mode: $SCENARIO_MODE)..."

    # Isolate GSETTINGS_BACKEND and all XDG directories so the user's real dconf
    # settings, cache, config, state, and ~/.local/share/gnome-shell/extensions remain untouched.
    local SCENARIO_RC=0
    XDG_DATA_HOME="$TMP_XDG_DATA_HOME" \
    XDG_CONFIG_HOME="$TMP_XDG_ROOT/config" \
    XDG_CACHE_HOME="$TMP_XDG_ROOT/cache" \
    XDG_STATE_HOME="$TMP_XDG_ROOT/state" \
    GSETTINGS_BACKEND=memory \
    dbus-run-session -- bash "$SCENARIO_FILE" "$UUID" "$OUT_DIR" "$LOG_FILE" "$SCENARIO_MODE" || SCENARIO_RC=$?

    echo "==> Captures:"
    shopt -s nullglob
    local PNG_FILES=("$OUT_DIR"/*.png)
    shopt -u nullglob
    if [[ "${#PNG_FILES[@]}" -gt 0 ]]; then
        ls -lh "${PNG_FILES[@]}"
    else
        echo "(no screenshots captured)"
    fi

    local FAILED=0

    if [[ "$SCENARIO_RC" -ne 0 ]]; then
        echo "[ERROR] Visual scenario exited with non-zero status: $SCENARIO_RC"
        FAILED=1
    fi

    local EXTENSION_ENABLED=""
    local EXTENSION_STATE=""
    local REQUIRED_SHOTS=""
    local EXPECT_METRICS=""

    echo "==> Extension enablement check:"
    if [[ -f "$STATUS_FILE" ]]; then
        # shellcheck disable=SC1090
        source "$STATUS_FILE"
        if [[ "${EXTENSION_ENABLED:-false}" == "true" ]]; then
            echo "EXTENSION_ENABLED=true (state: ${EXTENSION_STATE:-ACTIVE})"
        else
            echo "[ERROR] Target extension $UUID did not reach enabled/active state (state: ${EXTENSION_STATE:-unknown})"
            FAILED=1
        fi
    else
        echo "[ERROR] Missing scenario status file: $STATUS_FILE"
        FAILED=1
    fi

    echo "==> Screenshot verification:"
    local NON_EMPTY_PNGS=0
    local png
    for png in "${PNG_FILES[@]}"; do
        if [[ -s "$png" ]]; then
            NON_EMPTY_PNGS=$((NON_EMPTY_PNGS + 1))
        else
            echo "[ERROR] Empty screenshot file: $(basename "$png")"
            FAILED=1
        fi
    done

    if [[ "$NON_EMPTY_PNGS" -eq 0 ]]; then
        echo "[ERROR] No non-empty screenshots were produced in $OUT_DIR"
        FAILED=1
    fi

    if [[ -n "${REQUIRED_SHOTS:-}" ]]; then
        local required_shot
        for required_shot in $REQUIRED_SHOTS; do
            if [[ ! -s "$OUT_DIR/$required_shot" ]]; then
                echo "[ERROR] Expected screenshot missing or empty: $required_shot"
                FAILED=1
            fi
        done
    elif [[ "$SCENARIO_MODE" == "generic" ]]; then
        if [[ ! -s "$OUT_DIR/01-idle.png" ]]; then
            echo "[ERROR] Expected generic screenshot missing or empty: 01-idle.png"
            FAILED=1
        fi
    fi

    if ! verify_metrics_report "$METRICS_FILE" "$SCENARIO_MODE" "${EXPECT_METRICS:-false}"; then
        FAILED=1
    fi

    echo "==> Error check:"
    local UUID_REGEX
    UUID_REGEX="$(printf '%s' "$UUID" | sed -E 's/[][(){}.^$+*?|\\]/\\&/g')"
    if [[ ! -f "$LOG_FILE" ]]; then
        echo "[ERROR] Missing GNOME Shell log file: $LOG_FILE"
        FAILED=1
    elif grep -iE "${UUID_REGEX}|extensions/${SLUG}(/|[^A-Za-z0-9_-]|$)|nomon|JS ERROR|Exception|TypeError|ReferenceError|SyntaxError" "$LOG_FILE"; then
        echo "==> Errors found in $LOG_FILE"
        FAILED=1
    else
        echo "ZERO_ERRORS"
    fi

    if [[ "$FAILED" -ne 0 ]]; then
        echo "==> Visual test FAILED for $UUID"
        return 1
    fi

    echo "==> Visual test PASSED for $UUID ($NON_EMPTY_PNGS screenshot(s) verified)"
    return 0
}

run_coexistence_test() {
    local SLUGS=("$@")
    if [[ "${#SLUGS[@]}" -eq 0 ]]; then
        while IFS= read -r slug; do
            [[ -n "$slug" ]] && SLUGS+=("$slug")
        done < <(discover_all_slugs)
    fi

    if [[ "${#SLUGS[@]}" -eq 0 ]]; then
        echo "Error: no extensions with metadata.json found under extensions/." >&2
        return 1
    fi

    local UUIDS=()
    local UUID_REGEX_PARTS=()
    local SLUG_REGEX_PARTS=()
    local slug ext_dir uuid escaped_uuid
    for slug in "${SLUGS[@]}"; do
        nomon_validate_slug "$slug" || return 1
        ext_dir="$ROOT_DIR/extensions/$slug"
        if [[ ! -f "$ext_dir/metadata.json" ]]; then
            nomon_log_error "extensions/$slug/metadata.json not found."
            return 1
        fi
        uuid="$(nomon_get_uuid "$ext_dir")"
        if [[ -z "$uuid" ]]; then
            nomon_log_error "uuid not found in extensions/$slug/metadata.json."
            return 1
        fi
        UUIDS+=("$uuid")
        escaped_uuid="$(printf '%s' "$uuid" | sed -E 's/[][(){}.^$+*?|\\]/\\&/g')"
        UUID_REGEX_PARTS+=("$escaped_uuid")
        SLUG_REGEX_PARTS+=("extensions/${slug}(/|[^A-Za-z0-9_-]|$)")
    done

    local OUT_DIR="$ROOT_DIR/dist/test-visual/coexistence"
    local LOG_FILE="$OUT_DIR/gnome-shell.log"
    local STATUS_FILE="$OUT_DIR/scenario-status.env"
    local METRICS_FILE="$OUT_DIR/frame-metrics.json"

    mkdir -p -- "$OUT_DIR"
    rm -f -- "$OUT_DIR"/*.png "$LOG_FILE" "$STATUS_FILE" "$METRICS_FILE"

    create_isolated_xdg_root
    local TMP_XDG_ROOT="$ISOLATED_XDG_ROOT"
    local TMP_XDG_DATA_HOME="$TMP_XDG_ROOT/data"

    for slug in "${SLUGS[@]}"; do
        NOMON_INSTALL_DIR="" XDG_DATA_HOME="$TMP_XDG_DATA_HOME" "$ROOT_DIR/scripts/build.sh" --install -- "$slug"
    done

    local UUID_CSV
    UUID_CSV="$(IFS=,; echo "${UUIDS[*]}")"

    echo "==> Running isolated headless GNOME Shell coexistence test for ${#UUIDS[@]} extension(s): ${UUIDS[*]}"

    local SCENARIO_RC=0
    XDG_DATA_HOME="$TMP_XDG_DATA_HOME" \
    XDG_CONFIG_HOME="$TMP_XDG_ROOT/config" \
    XDG_CACHE_HOME="$TMP_XDG_ROOT/cache" \
    XDG_STATE_HOME="$TMP_XDG_ROOT/state" \
    GSETTINGS_BACKEND=memory \
    dbus-run-session -- bash "$ROOT_DIR/scripts/visual-scenario.sh" "$UUID_CSV" "$OUT_DIR" "$LOG_FILE" "coexistence" || SCENARIO_RC=$?

    echo "==> Captures:"
    shopt -s nullglob
    local PNG_FILES=("$OUT_DIR"/*.png)
    shopt -u nullglob
    if [[ "${#PNG_FILES[@]}" -gt 0 ]]; then
        ls -lh "${PNG_FILES[@]}"
    else
        echo "(no screenshots captured)"
    fi

    local FAILED=0
    if [[ "$SCENARIO_RC" -ne 0 ]]; then
        echo "[ERROR] Coexistence scenario exited with non-zero status: $SCENARIO_RC"
        FAILED=1
    fi

    local EXTENSION_ENABLED=""
    local EXTENSION_STATE=""
    local REQUIRED_SHOTS=""
    local EXPECT_METRICS=""

    echo "==> Coexistence extension enablement check:"
    if [[ -f "$STATUS_FILE" ]]; then
        # shellcheck disable=SC1090
        source "$STATUS_FILE"
        if [[ "${EXTENSION_ENABLED:-false}" == "true" ]]; then
            echo "EXTENSION_ENABLED=true (state: ${EXTENSION_STATE:-ACTIVE})"
        else
            echo "[ERROR] One or more extensions failed to reach ACTIVE state in coexistence mode (state: ${EXTENSION_STATE:-unknown})"
            FAILED=1
        fi
    else
        echo "[ERROR] Missing scenario status file: $STATUS_FILE"
        FAILED=1
    fi

    echo "==> Screenshot verification:"
    local NON_EMPTY_PNGS=0
    local png
    for png in "${PNG_FILES[@]}"; do
        if [[ -s "$png" ]]; then
            NON_EMPTY_PNGS=$((NON_EMPTY_PNGS + 1))
        else
            echo "[ERROR] Empty screenshot file: $(basename "$png")"
            FAILED=1
        fi
    done

    if [[ "$NON_EMPTY_PNGS" -eq 0 ]]; then
        echo "[ERROR] No non-empty screenshots were produced in $OUT_DIR"
        FAILED=1
    fi

    if [[ -n "${REQUIRED_SHOTS:-}" ]]; then
        local required_shot
        for required_shot in $REQUIRED_SHOTS; do
            if [[ ! -s "$OUT_DIR/$required_shot" ]]; then
                echo "[ERROR] Expected screenshot missing or empty: $required_shot"
                FAILED=1
            fi
        done
    fi

    echo "==> Error check:"
    local LOG_PATTERN
    LOG_PATTERN="$(IFS='|'; echo "${UUID_REGEX_PARTS[*]}|${SLUG_REGEX_PARTS[*]}|nomon|JS ERROR|Exception|TypeError|ReferenceError|SyntaxError")"
    if [[ ! -f "$LOG_FILE" ]]; then
        echo "[ERROR] Missing GNOME Shell log file: $LOG_FILE"
        FAILED=1
    elif grep -iE "$LOG_PATTERN" "$LOG_FILE"; then
        echo "==> Errors found in $LOG_FILE"
        FAILED=1
    else
        echo "ZERO_ERRORS"
    fi

    if [[ "$FAILED" -ne 0 ]]; then
        echo "==> Coexistence visual test FAILED"
        return 1
    fi

    echo "==> Coexistence visual test PASSED (${#UUIDS[@]} extensions, $NON_EMPTY_PNGS screenshot(s) verified)"
    return 0
}

COEXISTENCE_MODE=false
RAW_POSITIONAL_SLUGS=()
while [[ $# -gt 0 ]]; do
    case "$1" in
        --coexistence|--together)
            COEXISTENCE_MODE=true
            shift
            ;;
        -h|--help)
            echo "Usage: $0 [--coexistence|--together] [extension-slug ...]"
            exit 0
            ;;
        --)
            shift
            while [[ $# -gt 0 ]]; do
                RAW_POSITIONAL_SLUGS+=("$1")
                shift
            done
            ;;
        -*)
            echo "Error: unknown option '$1'." >&2
            echo "Usage: $0 [--coexistence|--together] [extension-slug ...]" >&2
            exit 2
            ;;
        *)
            RAW_POSITIONAL_SLUGS+=("$1")
            shift
            ;;
    esac
done

POSITIONAL_SLUGS=()
declare -A SEEN_VISUAL_SLUGS=()
if [[ "${#RAW_POSITIONAL_SLUGS[@]}" -gt 0 ]]; then
    for raw_target in "${RAW_POSITIONAL_SLUGS[@]}"; do
        parsed_parts="$(nomon_split_csv_targets "$raw_target")" || exit 1
        while IFS= read -r part; do
            [[ -n "$part" ]] || continue
            nomon_validate_slug "$part" || exit 1
            if [[ -z "${SEEN_VISUAL_SLUGS[$part]+x}" ]]; then
                SEEN_VISUAL_SLUGS["$part"]=1
                POSITIONAL_SLUGS+=("$part")
            fi
        done <<< "$parsed_parts"
    done
fi

if [[ "$COEXISTENCE_MODE" == "true" ]]; then
    run_coexistence_test "${POSITIONAL_SLUGS[@]}"
    exit $?
fi

if [[ "${#POSITIONAL_SLUGS[@]}" -eq 1 ]]; then
    run_visual_test "${POSITIONAL_SLUGS[0]}"
    exit $?
fi

SCENARIO_SLUGS=()
if [[ "${#POSITIONAL_SLUGS[@]}" -gt 1 ]]; then
    SCENARIO_SLUGS=("${POSITIONAL_SLUGS[@]}")
else
    while IFS= read -r slug; do
        [[ -n "$slug" ]] && SCENARIO_SLUGS+=("$slug")
    done < <(discover_all_slugs)
fi

if [[ "${#SCENARIO_SLUGS[@]}" -eq 0 ]]; then
    echo "Usage: $0 [--coexistence|--together] [extension-slug ...]" >&2
    echo "Error: no extensions with metadata.json found under extensions/." >&2
    exit 1
fi

OVERALL_FAILED=0
for slug in "${SCENARIO_SLUGS[@]}"; do
    if ! run_visual_test "$slug"; then
        OVERALL_FAILED=1
    fi
done

if [[ "$OVERALL_FAILED" -ne 0 ]]; then
    echo "==> One or more extension visual tests FAILED."
    exit 1
fi

echo "==> All ${#SCENARIO_SLUGS[@]} extension visual test(s) PASSED."
