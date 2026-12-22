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

visual_register_cleanup() {
    VISUAL_CLEANUP_HOOKS+=("$1")
}

_visual_cleanup() {
    local i
    for ((i = ${#VISUAL_CLEANUP_HOOKS[@]} - 1; i >= 0; i--)); do
        "${VISUAL_CLEANUP_HOOKS[$i]}" 2>/dev/null || true
    done
    if [[ "${GS_PID:-0}" != "0" ]]; then
        kill "$GS_PID" 2>/dev/null || true
        wait "$GS_PID" 2>/dev/null || true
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

# --- frame-time & allocation smoothness instrumentation ----------------------
# Injected strictly in the test scenario via org.gnome.Shell.Eval so production
# extension code carries zero measurement overhead.
# Optional argument $1: style class name of an actor to count allocation notifications on.
metrics_init() {
    local actor_class="${1:-}"
    local sw_render="false"
    if [[ "${LIBGL_ALWAYS_SOFTWARE:-0}" == "1" || "${LIBGL_ALWAYS_SOFTWARE:-}" == "true" ]]; then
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
    local state=""
    for _ in $(seq 1 25); do
        local eval_out
        eval_out="$(shell_eval "
            (() => {
                const ext = Main.extensionManager.lookup('$UUID');
                return ext ? String(ext.state) : 'MISSING';
            })();")"
        state="$(printf '%s\n' "$eval_out" | sed -nE "s/.*'\"?([A-Za-z0-9_]+)\"?'.*/\1/p" | head -n 1)"
        # ExtensionState.ACTIVE === 1
        if [[ "$state" == "1" ]]; then
            visual_write_status "true" "ACTIVE"
            echo "[scenario] Extension $UUID is ACTIVE"
            return 0
        fi
        # ExtensionState.ERROR === 3
        if [[ "$state" == "3" ]]; then
            visual_write_status "false" "ERROR"
            echo "[scenario] ERROR: Extension $UUID entered ERROR state" >&2
            gnome-extensions info "$UUID" 2>&1 || true
            return 1
        fi
        sleep 0.2
    done

    visual_write_status "false" "${state:-UNKNOWN}"
    echo "[scenario] ERROR: Extension $UUID did not reach ACTIVE state (last state: ${state:-unknown})" >&2
    gnome-extensions info "$UUID" 2>&1 || true
    return 1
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

    gnome-shell --wayland --headless --virtual-monitor 1280x720 --unsafe-mode >"$LOG_FILE" 2>&1 &
    GS_PID=$!
    trap _visual_cleanup EXIT

    local shell_ready=false
    for _ in $(seq 1 50); do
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

    local ext_registered=false
    for _ in $(seq 1 40); do
        if shell_eval "Boolean(Main.extensionManager && Main.extensionManager.lookup('${UUID}'))" \
            | grep -qE "^\(true,[[:space:]]*['\"]?true['\"]?\)" \
            || grep -q 'GNOME Shell started' "$LOG_FILE" 2>/dev/null; then
            ext_registered=true
            break
        fi
        sleep 0.25
    done

    if [[ "$ext_registered" != "true" ]]; then
        echo "[scenario] WARN: Extension $UUID not yet registered in Main.extensionManager.lookup(); continuing with enable." >&2
    fi

    gnome-extensions enable "$UUID" >/dev/null 2>&1 || true
    if ! verify_extension_enabled; then
        return 1
    fi

    sleep 1.5
    pointer_init || return 1
    pointer_move 640 500 || return 1
    return 0
}

# --- generic scenario when executed directly ---------------------------------
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    visual_harness_init "$1" "$2" "$3" "${4:-generic}" "01-idle.png" "false" || exit 1

    shot 01-idle || exit 1

    shell_eval_checked "overview_show" "Main.overview.show(); 'overview-open';" >/dev/null || true
    sleep 0.9
    shot 02-overview || true
    shell_eval_checked "overview_hide" "Main.overview.hide(); 'overview-closed';" >/dev/null || true
    sleep 0.6

    gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
fi
