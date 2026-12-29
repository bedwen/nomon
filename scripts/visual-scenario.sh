#!/usr/bin/env bash
# Shared visual test harness executed INSIDE an isolated dbus session by
# scripts/test-visual.sh.
#
# Can be sourced by per-extension scenarios (extensions/<slug>/test-visual-scenario.sh)
# to reuse headless GNOME Shell boot, D-Bus eval, virtual pointer, screenshot,
# and frame-time metrics helpers, or executed directly for generic extensions.
set -uo pipefail

GS_PID=0
VISUAL_CLEANUP_HOOKS=()
VISUAL_TMP_WORK_DIR=""
WAYLAND_TEST_WIN_PID=0

visual_register_cleanup() {
    VISUAL_CLEANUP_HOOKS+=("$1")
}

_visual_cleanup() {
    local i
    for ((i = ${#VISUAL_CLEANUP_HOOKS[@]} - 1; i >= 0; i--)); do
        "${VISUAL_CLEANUP_HOOKS[$i]}" 2>/dev/null || true
    done
    if [[ "${WAYLAND_TEST_WIN_PID:-0}" != "0" ]]; then
        kill "$WAYLAND_TEST_WIN_PID" 2>/dev/null || true
        wait "$WAYLAND_TEST_WIN_PID" 2>/dev/null || true
        WAYLAND_TEST_WIN_PID=0
    fi
    if [[ "${GS_PID:-0}" != "0" ]]; then
        kill "$GS_PID" 2>/dev/null || true
        for _ in $(seq 1 20); do
            if ! kill -0 "$GS_PID" 2>/dev/null; then
                break
            fi
            sleep 0.1
        done
        if kill -0 "$GS_PID" 2>/dev/null; then
            kill -9 "$GS_PID" 2>/dev/null || true
        fi
        wait "$GS_PID" 2>/dev/null || true
        GS_PID=0
    fi
    if [[ -n "${VISUAL_TMP_WORK_DIR:-}" && -d "$VISUAL_TMP_WORK_DIR" ]]; then
        rm -rf -- "$VISUAL_TMP_WORK_DIR"
        VISUAL_TMP_WORK_DIR=""
    fi
}

visual_write_status() {
    local enabled="$1"
    local state="$2"
    {
        printf 'SCENARIO_MODE=%q\n' "${MODE:-generic}"
        printf 'EXTENSION_ENABLED=%q\n' "$enabled"
        printf 'EXTENSION_STATE=%q\n' "$state"
        printf 'REQUIRED_SHOTS=%q\n' "${REQUIRED_SHOTS:-}"
        printf 'EXPECT_METRICS=%q\n' "${EXPECT_METRICS:-false}"
    } >"$STATUS_FILE"
}

shell_eval() {
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.gnome.Shell.Eval "$1" 2>&1
}

# Evaluates JS via org.gnome.Shell.Eval and verifies the call succeeded and
# returned a `(true, ...)` tuple. Prints the raw D-Bus reply on stdout, or
# logs a diagnostic to stderr and returns 1 on failure.
shell_eval_checked() {
    local label="$1"
    local code="$2"
    local out=""
    local rc=0

    out="$(shell_eval "$code")" || rc=$?
    if [[ "$rc" -ne 0 || "$out" != "(true,"* ]]; then
        echo "[scenario] ERROR: org.gnome.Shell.Eval failed ($label, rc=$rc): $out" >&2
        return 1
    fi
    printf '%s\n' "$out"
    return 0
}

shot() {
    local target="$OUT_DIR/$1.png"
    gdbus call --session --dest org.gnome.Shell.Screenshot \
        --object-path /org/gnome/Shell/Screenshot \
        --method org.gnome.Shell.Screenshot.Screenshot \
        false false "$target" >/dev/null 2>&1 || true
    if [[ ! -s "$target" ]]; then
        echo "[scenario] WARN: screenshot failed or empty: $1.png" >&2
        return 1
    fi
    return 0
}

# --- virtual pointer helpers -------------------------------------------------
pointer_init() {
    shell_eval_checked "pointer_init" "
        (() => {
            const C = imports.gi.Clutter;
            globalThis.__ptr ??= global.stage.context.get_backend()
                .get_default_seat().create_virtual_device(C.InputDeviceType.POINTER_DEVICE);
            return 'ptr-ready';
        })();" >/dev/null
}

pointer_move() {
    shell_eval_checked "pointer_move" "
        globalThis.__ptr.notify_absolute_motion(imports.gi.GLib.get_monotonic_time(), $1, $2);
        'moved';" >/dev/null
}

pointer_push_up() {
    for _ in 1 2 3 4 5 6; do
        shell_eval_checked "pointer_push_up" "
            globalThis.__ptr.notify_relative_motion(imports.gi.GLib.get_monotonic_time(), 0, -25);
            'pushed';" >/dev/null
        sleep 0.05
    done
}

pointer_click() {
    shell_eval_checked "pointer_click" "
        (() => {
            const C = imports.gi.Clutter;
            const t = imports.gi.GLib.get_monotonic_time();
            globalThis.__ptr.notify_button(t, C.BUTTON_PRIMARY, C.ButtonState.PRESSED);
            globalThis.__ptr.notify_button(t + 20000, C.BUTTON_PRIMARY, C.ButtonState.RELEASED);
            return 'clicked';
        })();" >/dev/null
}

# Prints "x y" of the center of the first actor matching a JS predicate.
# Handles both JSON-stringified ("(true, '\"X Y\"')") and plain ("(true, 'X Y')") Eval output.
parse_eval_coords() {
    sed -nE "s/.*'\"?(-?[0-9]+ -?[0-9]+)\"?'.*/\1/p"
}

actor_center() {
    local result
    result="$(shell_eval "
        (() => {
            const find = (a, f) => {
                if (!a) return null;
                if (f(a)) return a;
                for (const c of (a.get_children?.() ?? [])) {
                    const r = find(c, f);
                    if (r) return r;
                }
                return null;
            };
            const target = find(global.stage, a => $1);
            if (!target) return 'none';
            const [x, y] = target.get_transformed_position();
            const [w, h] = target.get_transformed_size();
            return Math.round(x + w / 2) + ' ' + Math.round(y + h / 2);
        })();")"
    printf '%s\n' "$result" | parse_eval_coords
}

set_pref() {
    shell_eval_checked "set_pref" "
        Main.extensionManager.lookup('$UUID').stateObj.getSettings().$1;
        'pref-set';" >/dev/null
}

# --- shared actor visibility, polling, metric, and Wayland window helpers ----
_actor_matches_visible() {
    local predicate="$1"
    local eval_out
    eval_out="$(shell_eval "
        (() => {
            const find = (a, f) => {
                if (!a) return null;
                if (f(a)) return a;
                for (const c of (a.get_children?.() ?? [])) {
                    const r = find(c, f);
                    if (r) return r;
                }
                return null;
            };
            const target = find(global.stage, a => ($predicate));
            if (!target) return 'missing';
            const [w, h] = target.get_transformed_size();
            const shown = Boolean(target.visible) && target.opacity > 0 && w > 0 && h > 0;
            return shown ? 'visible' : 'hidden';
        })();")"
    if printf '%s\n' "$eval_out" | grep -qE "^\(true,[[:space:]]*['\"]{0,2}visible['\"]{0,2}\)[[:space:]]*$"; then
        return 0
    fi
    return 1
}

assert_actor_visible() {
    local predicate="$1"
    local label="${2:-actor}"
    if ! _actor_matches_visible "$predicate"; then
        echo "[scenario] ERROR: Expected actor to be visible ($label)" >&2
        return 1
    fi
    return 0
}

assert_actor_hidden() {
    local predicate="$1"
    local label="${2:-actor}"
    if _actor_matches_visible "$predicate"; then
        echo "[scenario] ERROR: Expected actor to be hidden ($label)" >&2
        return 1
    fi
    return 0
}

wait_for_actor() {
    local predicate="$1"
    local timeout_ms="${2:-3000}"
    local label="${3:-actor}"
    local step_ms=100
    local max_steps=$(( (timeout_ms + step_ms - 1) / step_ms ))
    for _ in $(seq 1 "$max_steps"); do
        if _actor_matches_visible "$predicate"; then
            return 0
        fi
        sleep 0.1
    done
    echo "[scenario] ERROR: Timed out after ${timeout_ms}ms waiting for actor ($label)" >&2
    return 1
}

wait_for_startup_settled() {
    local timeout_ms="${1:-5000}"
    local step_ms=200
    local max_steps=$(( (timeout_ms + step_ms - 1) / step_ms ))
    local eval_out
    for _ in $(seq 1 "$max_steps"); do
        if [[ "${GS_PID:-0}" != "0" ]] && ! kill -0 "$GS_PID" 2>/dev/null; then
            echo "[scenario] ERROR: Headless GNOME Shell exited while waiting for startup animation to settle." >&2
            return 1
        fi
        eval_out="$(shell_eval "
            (() => {
                const startingUp = Boolean(Main.layoutManager?._startingUp);
                const overviewVisible = Boolean(Main.overview?.visible);
                return (!startingUp && !overviewVisible) ? 'settled' : 'pending';
            })();")"
        if printf '%s\n' "$eval_out" | grep -qE "^\(true,[[:space:]]*['\"]{0,2}settled['\"]{0,2}\)[[:space:]]*$"; then
            return 0
        fi
        sleep 0.2
    done
    echo "[scenario] WARN: Startup animation did not settle within ${timeout_ms}ms; continuing." >&2
    return 0
}

# Validates a numeric scenario metric is non-empty, a positive integer, and < max.
assert_positive_int_lt() {
    local value="${1:-}"
    local max_val="$2"
    local label="${3:-metric}"
    if [[ -z "$value" || "$value" == "null" || ! "$value" =~ ^[0-9]+$ ]]; then
        echo "[scenario] ERROR: Invalid or empty metric for $label: '${value}'" >&2
        return 1
    fi
    if (( value <= 0 || value >= max_val )); then
        echo "[scenario] ERROR: Metric out of bounds for $label: ${value} (expected 1..$((max_val - 1)))" >&2
        return 1
    fi
    return 0
}

launch_wayland_test_window() {
    local title="${1:-Nomon Visual Test Window}"
    local fullscreen="${2:-false}"

    local wayland_out wayland_name
    wayland_out="$(shell_eval_checked "wayland_display" "global.context?.get_wayland_display_name?.() || imports.gi.GLib.getenv('WAYLAND_DISPLAY') || '';")" || wayland_out=""
    wayland_name="$(printf '%s\n' "$wayland_out" | sed -nE "s/.*'\"?([^'\"]*)\"?'.*/\1/p" | head -n 1)"
    if [[ -z "$wayland_name" && -n "${LOG_FILE:-}" && -f "$LOG_FILE" ]]; then
        wayland_name="$(grep -oE "Using Wayland display name '[^']+'" "$LOG_FILE" | tail -n 1 | sed -E "s/.*'([^']+)'/\1/")"
    fi
    if [[ -z "$wayland_name" ]]; then
        echo "[scenario] ERROR: Empty WAYLAND_DISPLAY name from headless GNOME Shell." >&2
        return 1
    fi

    if [[ -z "${VISUAL_TMP_WORK_DIR:-}" ]]; then
        VISUAL_TMP_WORK_DIR="$(mktemp -d /tmp/nomon-visual-work.XXXXXX)"
    fi
    local win_script="$VISUAL_TMP_WORK_DIR/test-window.mjs"
    cat >"$win_script" <<'EOF'
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

const title = ARGV[0] || 'Nomon Visual Test Window';
const fullscreen = ARGV[1] === 'true';

const app = new Gtk.Application({
    application_id: 'local.nomon.VisualTestWindow',
    flags: Gio.ApplicationFlags.NON_UNIQUE,
});
app.connect('activate', () => {
    const win = new Gtk.ApplicationWindow({
        application: app,
        title,
        default_width: 640,
        default_height: 400,
    });
    if (fullscreen)
        win.fullscreen();
    win.present();
});
app.run([]);
EOF

    WAYLAND_DISPLAY="$wayland_name" GDK_BACKEND=wayland GTK_A11Y=none \
        gjs -m "$win_script" "$title" "$fullscreen" >/dev/null 2>&1 &
    WAYLAND_TEST_WIN_PID=$!
    return 0
}

close_wayland_test_window() {
    if [[ "${WAYLAND_TEST_WIN_PID:-0}" != "0" ]]; then
        kill "$WAYLAND_TEST_WIN_PID" 2>/dev/null || true
        wait "$WAYLAND_TEST_WIN_PID" 2>/dev/null || true
        WAYLAND_TEST_WIN_PID=0
    fi
}

# --- frame-time & allocation smoothness instrumentation ----------------------
# Injected strictly in the test scenario via org.gnome.Shell.Eval so production
# extension code carries zero measurement overhead.
# Optional argument $1: style class name of an actor to count allocation notifications on.
metrics_init() {
    local actor_class="${1:-}"
    local sw_render="false"
    if [[ "${LIBGL_ALWAYS_SOFTWARE:-0}" == "1" \
        || "${LIBGL_ALWAYS_SOFTWARE:-}" == "true" \
        || "${GALLIUM_DRIVER:-}" == "llvmpipe" \
        || "${GALLIUM_DRIVER:-}" == "softpipe" \
        || "${MESA_LOADER_DRIVER_OVERRIDE:-}" == "llvmpipe" \
        || "${MESA_LOADER_DRIVER_OVERRIDE:-}" == "swrast" ]]; then
        sw_render="true"
    fi
    # NOTE: Avoid literal backslash-n inside JS string literals here because
    # gdbus unescapes C-style escape sequences in string arguments, which turns
    # '\n' into a raw newline and triggers a JS SyntaxError.
    shell_eval_checked "metrics_init" "
        (() => {
            const GLib = imports.gi.GLib;
            const trackedClass = '$actor_class';
            const findActor = (a, pred) => {
                if (!a) return null;
                if (pred(a)) return a;
                for (const c of (a.get_children?.() ?? [])) {
                    const found = findActor(c, pred);
                    if (found) return found;
                }
                return null;
            };
            const round2 = v => Math.round(v * 100) / 100;
            globalThis.__nomonMetrics = {
                mode: '$MODE',
                softwareRendering: $sw_render,
                dropThresholdMs: Number($DROP_THRESHOLD_MS) || 33.34,
                phases: [],
                _active: null,
                start(phaseName) {
                    this.stop();
                    const frameTimes = [];
                    let allocCount = 0;
                    let stageSignal = 'after-update';
                    let stageSubId = 0;
                    const onFrame = () => {
                        frameTimes.push(GLib.get_monotonic_time());
                    };
                    try {
                        stageSubId = global.stage.connect('after-update', onFrame);
                    } catch {
                        stageSubId = 0;
                    }
                    if (!stageSubId) {
                        stageSignal = 'after-paint';
                        try {
                            stageSubId = global.stage.connect('after-paint', onFrame);
                        } catch {
                            stageSubId = 0;
                        }
                    }
                    const trackedActor = trackedClass
                        ? findActor(global.stage, a => a.has_style_class_name?.(trackedClass))
                        : null;
                    let allocSubId = 0;
                    if (trackedActor) {
                        try {
                            allocSubId = trackedActor.connect('notify::allocation', () => {
                                allocCount += 1;
                            });
                        } catch {
                            allocSubId = 0;
                        }
                    }
                    this._active = {
                        phase: phaseName,
                        startUs: GLib.get_monotonic_time(),
                        frameTimes,
                        getAllocCount: () => allocCount,
                        stageSignal,
                        stageSubId,
                        trackedActor,
                        allocSubId,
                    };
                    return 'metrics-started';
                },
                stop() {
                    const act = this._active;
                    if (!act) return '';
                    this._active = null;
                    const endUs = GLib.get_monotonic_time();
                    if (act.stageSubId) {
                        try { global.stage.disconnect(act.stageSubId); } catch {}
                    }
                    if (act.trackedActor && act.allocSubId) {
                        try { act.trackedActor.disconnect(act.allocSubId); } catch {}
                    }
                    const intervals = [];
                    for (let i = 1; i < act.frameTimes.length; i++)
                        intervals.push((act.frameTimes[i] - act.frameTimes[i - 1]) / 1000);
                    intervals.sort((a, b) => a - b);
                    const sum = intervals.reduce((acc, v) => acc + v, 0);
                    const avgFrameMs = intervals.length > 0 ? round2(sum / intervals.length) : 0;
                    const p95Idx = intervals.length > 0
                        ? Math.min(intervals.length - 1, Math.ceil(intervals.length * 0.95) - 1)
                        : 0;
                    const p95FrameMs = intervals.length > 0 ? round2(intervals[p95Idx]) : 0;
                    const maxFrameMs = intervals.length > 0 ? round2(intervals[intervals.length - 1]) : 0;
                    const droppedFrames = intervals.filter(v => v > this.dropThresholdMs).length;
                    const result = {
                        phase: act.phase,
                        stageSignal: act.stageSignal,
                        durationMs: round2((endUs - act.startUs) / 1000),
                        frameCount: act.frameTimes.length,
                        avgFrameMs,
                        p95FrameMs,
                        maxFrameMs,
                        droppedFrames,
                        allocationCount: act.getAllocCount(),
                    };
                    this.phases.push(result);
                    return 'phase=' + result.phase
                        + ' frames=' + result.frameCount
                        + ' duration_ms=' + result.durationMs
                        + ' avg_ms=' + result.avgFrameMs
                        + ' p95_ms=' + result.p95FrameMs
                        + ' max_ms=' + result.maxFrameMs
                        + ' dropped=' + result.droppedFrames
                        + ' allocs=' + result.allocationCount;
                },
                writeReport(path) {
                    this.stop();
                    let totalFrames = 0;
                    let totalDroppedFrames = 0;
                    let totalAllocations = 0;
                    let worstMaxFrameMs = 0;
                    let worstP95FrameMs = 0;
                    for (const p of this.phases) {
                        totalFrames += p.frameCount;
                        totalDroppedFrames += p.droppedFrames;
                        totalAllocations += p.allocationCount;
                        if (p.maxFrameMs > worstMaxFrameMs) worstMaxFrameMs = p.maxFrameMs;
                        if (p.p95FrameMs > worstP95FrameMs) worstP95FrameMs = p.p95FrameMs;
                    }
                    const report = {
                        mode: this.mode,
                        softwareRendering: this.softwareRendering,
                        dropThresholdMs: this.dropThresholdMs,
                        phases: this.phases,
                        summary: {
                            phaseCount: this.phases.length,
                            totalFrames,
                            totalDroppedFrames,
                            totalAllocations,
                            worstP95FrameMs: round2(worstP95FrameMs),
                            worstMaxFrameMs: round2(worstMaxFrameMs),
                        },
                    };
                    const dir = GLib.path_get_dirname(path);
                    GLib.mkdir_with_parents(dir, 0o755);
                    const payload = JSON.stringify(report, null, 2) + String.fromCharCode(10);
                    const ok = GLib.file_set_contents(path, payload);
                    if (!ok)
                        throw new Error('GLib.file_set_contents returned false for ' + path);
                    return 'metrics-written';
                },
            };
            return 'metrics-ready';
        })();" >/dev/null
}

metrics_start() {
    local phase="$1"
    local out=""
    if ! out="$(shell_eval_checked "metrics_start:$phase" "globalThis.__nomonMetrics ? globalThis.__nomonMetrics.start('$phase') : 'metrics-uninit';")"; then
        return 1
    fi
    if [[ "$out" == *"metrics-uninit"* ]]; then
        echo "[metrics] ERROR: metrics_start ($phase) called before metrics_init succeeded: $out" >&2
        return 1
    fi
    return 0
}

metrics_stop() {
    local eval_out="" summary=""
    if ! eval_out="$(shell_eval_checked "metrics_stop" "globalThis.__nomonMetrics ? globalThis.__nomonMetrics.stop() : 'metrics-uninit';")"; then
        return 1
    fi
    if [[ "$eval_out" == *"metrics-uninit"* ]]; then
        echo "[metrics] ERROR: metrics_stop called before metrics_init succeeded: $eval_out" >&2
        return 1
    fi
    summary="$(printf '%s\n' "$eval_out" | sed -nE "s/.*'\"?([^'\"]+)\"?'.*/\1/p" | head -n 1)"
    if [[ -n "$summary" ]]; then
        echo "[metrics] $summary"
    fi
    return 0
}

metrics_write_report() {
    local out=""
    if ! out="$(shell_eval_checked "metrics_write_report" "globalThis.__nomonMetrics ? globalThis.__nomonMetrics.writeReport('$METRICS_FILE') : 'metrics-uninit';")"; then
        return 1
    fi
    if [[ "$out" == *"metrics-uninit"* ]]; then
        echo "[metrics] ERROR: metrics_write_report called before metrics_init succeeded: $out" >&2
        return 1
    fi
    if [[ ! -s "$METRICS_FILE" ]]; then
        echo "[metrics] ERROR: frame metrics report was not written or is empty: $METRICS_FILE" >&2
        return 1
    fi
    return 0
}

verify_extension_enabled() {
    local target_uuid="${1:-$UUID}"
    local write_status="${2:-true}"
    local state=""
    for _ in $(seq 1 25); do
        if [[ "${GS_PID:-0}" != "0" ]] && ! kill -0 "$GS_PID" 2>/dev/null; then
            [[ "$write_status" == "true" ]] && visual_write_status "false" "CRASHED"
            echo "[scenario] ERROR: Headless GNOME Shell exited unexpectedly while enabling $target_uuid" >&2
            return 1
        fi
        local eval_out
        eval_out="$(shell_eval "
            (() => {
                const ext = Main.extensionManager.lookup('$target_uuid');
                return ext ? String(ext.state) : 'MISSING';
            })();")"
        state="$(printf '%s\n' "$eval_out" | sed -nE "s/.*'\"?([A-Za-z0-9_]+)\"?'.*/\1/p" | head -n 1)"
        # ExtensionState.ACTIVE === 1
        if [[ "$state" == "1" ]]; then
            [[ "$write_status" == "true" ]] && visual_write_status "true" "ACTIVE"
            echo "[scenario] Extension $target_uuid is ACTIVE"
            return 0
        fi
        # ExtensionState.ERROR === 3
        if [[ "$state" == "3" ]]; then
            [[ "$write_status" == "true" ]] && visual_write_status "false" "ERROR"
            echo "[scenario] ERROR: Extension $target_uuid entered ERROR state" >&2
            gnome-extensions info "$target_uuid" 2>&1 || true
            return 1
        fi
        sleep 0.2
    done

    [[ "$write_status" == "true" ]] && visual_write_status "false" "${state:-UNKNOWN}"
    echo "[scenario] ERROR: Extension $target_uuid did not reach ACTIVE state (last state: ${state:-unknown})" >&2
    gnome-extensions info "$target_uuid" 2>&1 || true
    return 1
}

_visual_boot_headless_shell() {
    gnome-shell --wayland --headless --virtual-monitor 1280x720 --unsafe-mode >"$LOG_FILE" 2>&1 &
    GS_PID=$!
    trap _visual_cleanup EXIT INT TERM

    local shell_ready=false
    for _ in $(seq 1 50); do
        if ! kill -0 "$GS_PID" 2>/dev/null; then
            echo "[scenario] ERROR: Headless GNOME Shell exited prematurely during startup." >&2
            return 1
        fi
        if gdbus introspect --session --dest org.gnome.Shell \
            --object-path /org/gnome/Shell >/dev/null 2>&1 \
            && shell_eval "1+1" | grep -q '^(true,'; then
            shell_ready=true
            break
        fi
        sleep 0.3
    done

    if [[ "$shell_ready" != "true" ]]; then
        echo "[scenario] ERROR: Headless GNOME Shell did not become ready on D-Bus." >&2
        return 1
    fi
    return 0
}

wait_for_extensions_registered() {
    local -a target_uuids=("$@")
    [[ "${#target_uuids[@]}" -gt 0 ]] || return 0

    local js_list="" u
    for u in "${target_uuids[@]}"; do
        [[ -z "$u" ]] && continue
        if [[ -n "$js_list" ]]; then
            js_list+=", "
        fi
        js_list+="'${u}'"
    done
    [[ -n "$js_list" ]] || return 0

    local all_registered=false
    for _ in $(seq 1 40); do
        if [[ "${GS_PID:-0}" != "0" ]] && ! kill -0 "$GS_PID" 2>/dev/null; then
            echo "[scenario] ERROR: Headless GNOME Shell exited before extension registration." >&2
            return 1
        fi
        if shell_eval "(() => { const ids = [${js_list}]; return ids.every(id => { const ext = Main.extensionManager?.lookup?.(id); return Boolean(ext && ext.state !== undefined); }); })()" \
            | grep -qE "^\(true,[[:space:]]*['\"]?true['\"]?\)" \
            && grep -q 'GNOME Shell started' "$LOG_FILE" 2>/dev/null; then
            all_registered=true
            break
        fi
        sleep 0.25
    done

    if [[ "$all_registered" != "true" ]]; then
        echo "[scenario] WARN: One or more extensions (${target_uuids[*]}) not yet registered in Main.extensionManager.lookup(); continuing with enable." >&2
    fi
    return 0
}

visual_harness_init() {
    UUID="$1"
    OUT_DIR="$2"
    LOG_FILE="$3"
    MODE="${4:-generic}"
    REQUIRED_SHOTS="${5:-01-idle.png}"
    EXPECT_METRICS="${6:-false}"

    STATUS_FILE="$OUT_DIR/scenario-status.env"
    METRICS_FILE="$OUT_DIR/frame-metrics.json"
    DROP_THRESHOLD_MS="${VISUAL_DROP_THRESHOLD_MS:-33.34}"

    visual_write_status "false" "UNKNOWN"

    _visual_boot_headless_shell || return 1

    wait_for_extensions_registered "$UUID" || return 1

    local enable_out=""
    if ! enable_out="$(gnome-extensions enable "$UUID" 2>&1)"; then
        echo "[scenario] WARN: gnome-extensions enable $UUID returned non-zero: ${enable_out:-<no output>}" >&2
    fi
    if ! verify_extension_enabled "$UUID" "true"; then
        return 1
    fi

    wait_for_startup_settled 5000 || return 1
    sleep 1.5
    pointer_init || return 1
    pointer_move 640 500 || return 1
    return 0
}

run_coexistence_scenario() {
    local uuid_csv="$1"
    OUT_DIR="$2"
    LOG_FILE="$3"
    MODE="coexistence"
    REQUIRED_SHOTS="01-coexistence-idle.png"
    EXPECT_METRICS="false"
    STATUS_FILE="$OUT_DIR/scenario-status.env"
    METRICS_FILE="$OUT_DIR/frame-metrics.json"
    DROP_THRESHOLD_MS="${VISUAL_DROP_THRESHOLD_MS:-33.34}"

    visual_write_status "false" "UNKNOWN"

    _visual_boot_headless_shell || return 1

    local uuids=()
    IFS=',' read -r -a uuids <<< "$uuid_csv"

    wait_for_extensions_registered "${uuids[@]}" || return 1

    local u enable_out
    for u in "${uuids[@]}"; do
        [[ -z "$u" ]] && continue
        if ! enable_out="$(gnome-extensions enable "$u" 2>&1)"; then
            echo "[scenario] ERROR: Failed to enable $u in coexistence mode: ${enable_out:-<no output>}" >&2
            visual_write_status "false" "ENABLE_FAILED:$u"
            return 1
        fi
        if ! verify_extension_enabled "$u" "false"; then
            visual_write_status "false" "INACTIVE:$u"
            return 1
        fi
    done

    visual_write_status "true" "ACTIVE"
    wait_for_startup_settled 5000 || return 1
    sleep 1.5
    pointer_init || return 1
    pointer_move 640 500 || return 1

    shot 01-coexistence-idle || return 1

    # Exercise basic coexistence runtime checks across active extensions
    shell_eval_checked "coexistence_overview_show" "Main.overview.show(); 'overview-open';" >/dev/null || return 1
    sleep 0.6
    shot 02-coexistence-overview || true
    shell_eval_checked "coexistence_overview_hide" "Main.overview.hide(); 'overview-closed';" >/dev/null || return 1
    sleep 0.4

    # Probe D-Bus interfaces for active suite extensions when present
    if [[ ",$uuid_csv," == *",focus@nomon.local,"* ]]; then
        gdbus introspect --session --dest org.gnome.Shell --object-path /org/nomon/Focus >/dev/null 2>&1 || {
            echo "[scenario] ERROR: org.nomon.Focus D-Bus object missing in coexistence mode" >&2
            return 1
        }
    fi
    if [[ ",$uuid_csv," == *",salah@nomon.local,"* ]]; then
        gdbus introspect --session --dest org.gnome.Shell --object-path /org/nomon/Salah >/dev/null 2>&1 || {
            echo "[scenario] ERROR: org.nomon.Salah D-Bus object missing in coexistence mode" >&2
            return 1
        }
    fi
    if [[ ",$uuid_csv," == *",clip@nomon.local,"* ]]; then
        gdbus introspect --session --dest org.gnome.Shell --object-path /org/nomon/Clip >/dev/null 2>&1 || {
            echo "[scenario] ERROR: org.nomon.Clip D-Bus object missing in coexistence mode" >&2
            return 1
        }
    fi
    if [[ ",$uuid_csv," == *",file@nomon.local,"* ]]; then
        gdbus introspect --session --dest org.gnome.Shell --object-path /org/nomon/File >/dev/null 2>&1 || {
            echo "[scenario] ERROR: org.nomon.File D-Bus object missing in coexistence mode" >&2
            return 1
        }
    fi
    if [[ ",$uuid_csv," == *",shelf@nomon.local,"* ]]; then
        gdbus introspect --session --dest org.gnome.Shell --object-path /org/nomon/Shelf >/dev/null 2>&1 || {
            echo "[scenario] ERROR: org.nomon.Shelf D-Bus object missing in coexistence mode" >&2
            return 1
        }
    fi
    if [[ ",$uuid_csv," == *",island@nomon.local,"* ]]; then
        assert_actor_visible "a.has_style_class_name?.('nomon-island-pill')" "coexistence island pill" || return 1
    fi
    if [[ ",$uuid_csv," == *",touchpad@nomon.local,"* ]]; then
        shell_eval_checked "coexistence_touchpad_ready" "
            (() => {
                const ext = Main.extensionManager.lookup('touchpad@nomon.local')?.stateObj;
                if (!ext || !ext._hud || !ext._keybinding)
                    throw new Error('Touchpad extension runtime components missing in coexistence mode');
                return 'touchpad-ready';
            })();" >/dev/null || return 1
    fi

    return 0
}

# --- generic / coexistence scenario when executed directly -------------------
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    if [[ "${4:-generic}" == "coexistence" ]]; then
        run_coexistence_scenario "$1" "$2" "$3" || exit 1
        exit 0
    fi

    visual_harness_init "$1" "$2" "$3" "${4:-generic}" "01-idle.png" "false" || exit 1

    shot 01-idle || exit 1

    shell_eval_checked "overview_show" "Main.overview.show(); 'overview-open';" >/dev/null || true
    sleep 0.9
    shot 02-overview || true
    shell_eval_checked "overview_hide" "Main.overview.hide(); 'overview-closed';" >/dev/null || true
    sleep 0.6

    gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
fi
