#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_SLUG="${1:-}"
TMP_XDG_DIRS=()

cleanup_tmp_xdg() {
    local dir
    for dir in "${TMP_XDG_DIRS[@]}"; do
        [[ -n "$dir" && -d "$dir" ]] && rm -rf "$dir"
    done
}
trap cleanup_tmp_xdg EXIT

run_visual_test() {
    local SLUG="$1"
    local EXT_DIR="$ROOT_DIR/extensions/$SLUG"
    if [[ ! -f "$EXT_DIR/metadata.json" ]]; then
        echo "Error: extensions/$SLUG/metadata.json not found." >&2
        return 1
    fi

    local UUID
    UUID="$(sed -nE 's/.*"uuid"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$EXT_DIR/metadata.json" | head -n 1)"
    if [[ -z "$UUID" ]]; then
        echo "Error: uuid not found in extensions/$SLUG/metadata.json." >&2
        return 1
    fi

    local OUT_DIR="$ROOT_DIR/dist/test-visual/$SLUG"
    local LOG_FILE="$OUT_DIR/gnome-shell.log"
    local STATUS_FILE="$OUT_DIR/scenario-status.env"
    local METRICS_FILE="$OUT_DIR/frame-metrics.json"

    # Resolve scenario hook: extension-local hook > scripts/visual-scenarios/<slug>.sh > generic built-in scenario
    local CUSTOM_HOOK=false
    local SCENARIO_FILE=""
    local SCENARIO_MODE=""
    if [[ -f "$EXT_DIR/test-visual-scenario.sh" ]]; then
        SCENARIO_FILE="$EXT_DIR/test-visual-scenario.sh"
        SCENARIO_MODE="$SLUG"
        CUSTOM_HOOK=true
    elif [[ -f "$ROOT_DIR/scripts/visual-scenarios/$SLUG.sh" ]]; then
        SCENARIO_FILE="$ROOT_DIR/scripts/visual-scenarios/$SLUG.sh"
        SCENARIO_MODE="$SLUG"
        CUSTOM_HOOK=true
    else
        SCENARIO_FILE="$ROOT_DIR/scripts/visual-scenario.sh"
        SCENARIO_MODE="generic"
    fi

    mkdir -p "$OUT_DIR"
    rm -f "$OUT_DIR"/*.png "$LOG_FILE" "$STATUS_FILE" "$METRICS_FILE"

    local TMP_XDG_DATA_HOME
    TMP_XDG_DATA_HOME="$(mktemp -d /tmp/nomon-visual-xdg.XXXXXX)"
    TMP_XDG_DIRS+=("$TMP_XDG_DATA_HOME")

    XDG_DATA_HOME="$TMP_XDG_DATA_HOME" "$ROOT_DIR/scripts/build.sh" --install "$SLUG"

    echo "==> Running isolated headless GNOME Shell visual test for $UUID (mode: $SCENARIO_MODE)..."

    # Isolate both GSETTINGS_BACKEND and XDG_DATA_HOME so the user's real dconf
    # settings and ~/.local/share/gnome-shell/extensions remain untouched.
    local SCENARIO_RC=0
    XDG_DATA_HOME="$TMP_XDG_DATA_HOME" GSETTINGS_BACKEND=memory dbus-run-session -- bash "$SCENARIO_FILE" "$UUID" "$OUT_DIR" "$LOG_FILE" "$SCENARIO_MODE" || SCENARIO_RC=$?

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
    elif [[ "$CUSTOM_HOOK" == "true" ]]; then
        echo "[WARN] Custom scenario hook did not write $STATUS_FILE; skipping status-file enablement check."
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

    echo "==> Animation smoothness metrics:"
    if [[ -s "$METRICS_FILE" ]]; then
        local IS_SOFTWARE="false"
        if [[ "${LIBGL_ALWAYS_SOFTWARE:-0}" == "1" || "${LIBGL_ALWAYS_SOFTWARE:-}" == "true" ]]; then
            IS_SOFTWARE="true"
        fi

        local MAX_STALL_MS WARN_P95_MS MIN_FRAMES MAX_ALLOCS
        if [[ "$IS_SOFTWARE" == "true" ]]; then
            MAX_STALL_MS="${VISUAL_MAX_STALL_MS:-2000}"
            WARN_P95_MS="${VISUAL_WARN_P95_MS:-120}"
        else
            MAX_STALL_MS="${VISUAL_MAX_STALL_MS:-500}"
            WARN_P95_MS="${VISUAL_WARN_P95_MS:-34}"
        fi
        MIN_FRAMES="${VISUAL_MIN_FRAMES:-1}"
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
                const report = JSON.parse(new TextDecoder().decode(bytes));
                const phases = Array.isArray(report.phases) ? report.phases : [];
                let bad = false;
                print('mode=' + report.mode + ' software_rendering=' + Boolean(report.softwareRendering) + ' drop_threshold_ms=' + report.dropThresholdMs);
                for (const p of phases) {
                    print('  phase=' + p.phase
                        + ' frames=' + p.frameCount
                        + ' duration_ms=' + p.durationMs
                        + ' avg_ms=' + p.avgFrameMs
                        + ' p95_ms=' + p.p95FrameMs
                        + ' max_ms=' + p.maxFrameMs
                        + ' dropped=' + p.droppedFrames
                        + ' allocs=' + p.allocationCount);
                    if (p.frameCount < minFrames) {
                        print('  [ERROR] Phase ' + p.phase + ' recorded too few frames (' + p.frameCount + ' < ' + minFrames + ')');
                        bad = true;
                    }
                    if (p.maxFrameMs > maxStall) {
                        print('  [ERROR] Phase ' + p.phase + ' exceeded max frame stall threshold (' + p.maxFrameMs + 'ms > ' + maxStall + 'ms)');
                        bad = true;
                    }
                    if (typeof p.allocationCount === 'number' && Number.isFinite(maxAllocs) && maxAllocs >= 0 && p.allocationCount > maxAllocs) {
                        print('  [ERROR] Phase ' + p.phase + ' exceeded max allocation count threshold (' + p.allocationCount + ' > ' + maxAllocs + ')');
                        bad = true;
                    }
                    if (p.p95FrameMs > warnP95) {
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
                    + ' max_allocs_threshold=' + maxAllocs);
                if (phases.length === 0 || bad)
                    imports.system.exit(1);
            " "$METRICS_FILE" "$MAX_STALL_MS" "$MIN_FRAMES" "$WARN_P95_MS" "$MAX_ALLOCS" || METRICS_RC=$?
            if [[ "$METRICS_RC" -ne 0 ]]; then
                echo "[ERROR] Animation smoothness threshold check failed (see $METRICS_FILE)"
                FAILED=1
            fi
        else
            cat "$METRICS_FILE"
        fi
    elif [[ "${EXPECT_METRICS:-false}" == "true" ]]; then
        echo "[ERROR] Missing animation smoothness report: $METRICS_FILE"
        FAILED=1
    else
        echo "(smoothness metrics not collected for mode: $SCENARIO_MODE)"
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

if [[ -n "$TARGET_SLUG" ]]; then
    run_visual_test "$TARGET_SLUG"
    exit $?
fi

SCENARIO_SLUGS=()
while IFS= read -r meta_path; do
    [[ -n "$meta_path" ]] && SCENARIO_SLUGS+=("$(basename "$(dirname "$meta_path")")")
done < <(find "$ROOT_DIR/extensions" -maxdepth 2 -type f -name 'metadata.json' 2>/dev/null | sort)

if [[ "${#SCENARIO_SLUGS[@]}" -eq 0 ]]; then
    echo "Usage: $0 <extension-slug>" >&2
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
