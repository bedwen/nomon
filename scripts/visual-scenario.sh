#!/usr/bin/env bash
# Scenario executed INSIDE an isolated dbus session by scripts/test-visual.sh.
# Drives a headless GNOME Shell with virtual pointer input, verifies extension
# activation, and captures screenshots for either the island scenario or a
# generic extension verification scenario.
set -uo pipefail

UUID="$1"
OUT_DIR="$2"
LOG_FILE="$3"
MODE="${4:-}"
if [[ -z "$MODE" ]]; then
    if [[ "$UUID" == "island@nomon.local" ]]; then
        MODE="island"
    else
        MODE="generic"
    fi
fi

STATUS_FILE="$OUT_DIR/scenario-status.env"
METRICS_FILE="$OUT_DIR/frame-metrics.json"
FULLSCREEN_APP="$OUT_DIR/fullscreen-window.js"
DROP_THRESHOLD_MS="${VISUAL_DROP_THRESHOLD_MS:-33.34}"

printf 'SCENARIO_MODE=%s\nEXTENSION_ENABLED=false\nEXTENSION_STATE=UNKNOWN\n' "$MODE" >"$STATUS_FILE"

gnome-shell --wayland --headless --virtual-monitor 1280x720 --unsafe-mode >"$LOG_FILE" 2>&1 &
GS_PID=$!
FS_PID=0

cleanup() {
    [[ "$FS_PID" != "0" ]] && kill "$FS_PID" 2>/dev/null || true
    kill "$GS_PID" 2>/dev/null || true
    wait "$GS_PID" 2>/dev/null || true
    rm -f "$FULLSCREEN_APP"
}
trap cleanup EXIT

shell_eval() {
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.gnome.Shell.Eval "$1" 2>&1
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
    shell_eval "
        const C = imports.gi.Clutter;
        globalThis.__ptr ??= global.stage.context.get_backend()
            .get_default_seat().create_virtual_device(C.InputDeviceType.POINTER_DEVICE);
        'ptr-ready';" >/dev/null
}

pointer_move() {
    shell_eval "
        globalThis.__ptr.notify_absolute_motion(imports.gi.GLib.get_monotonic_time(), $1, $2);
        'moved';" >/dev/null
}

pointer_push_up() {
    for _ in 1 2 3 4 5 6; do
        shell_eval "
            globalThis.__ptr.notify_relative_motion(imports.gi.GLib.get_monotonic_time(), 0, -25);
            'pushed';" >/dev/null
        sleep 0.05
    done
}

pointer_click() {
    shell_eval "
        const C = imports.gi.Clutter;
        const t = imports.gi.GLib.get_monotonic_time();
        globalThis.__ptr.notify_button(t, C.BUTTON_PRIMARY, C.ButtonState.PRESSED);
        globalThis.__ptr.notify_button(t + 20000, C.BUTTON_PRIMARY, C.ButtonState.RELEASED);
        'clicked';" >/dev/null
}

# Prints "x y" of the center of the first actor matching a JS predicate.
# Handles both JSON-stringified ("(true, '\"X Y\"')") and plain ("(true, 'X Y')") Eval output.
parse_eval_coords() {
    sed -nE "s/.*'\"?(-?[0-9]+ -?[0-9]+)\"?'.*/\1/p"
}

actor_center() {
    local result
    result="$(shell_eval "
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
        if (!target) { 'none'; } else {
            const [x, y] = target.get_transformed_position();
            const [w, h] = target.get_transformed_size();
            \`\${Math.round(x + w / 2)} \${Math.round(y + h / 2)}\`;
        }")"
    printf '%s\n' "$result" | parse_eval_coords
}

set_pref() {
    shell_eval "
        Main.extensionManager.lookup('$UUID').stateObj.getSettings().$1;
        'pref-set';" >/dev/null
}

# --- frame-time & allocation smoothness instrumentation ----------------------
# Injected strictly in the test scenario via org.gnome.Shell.Eval so production
# extension code carries zero measurement overhead.
metrics_init() {
    local sw_render="false"
    if [[ "${LIBGL_ALWAYS_SOFTWARE:-0}" == "1" || "${LIBGL_ALWAYS_SOFTWARE:-}" == "true" ]]; then
        sw_render="true"
    fi
    shell_eval "
        const GLib = imports.gi.GLib;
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
                    stageSignal = 'after-paint';
                    try {
                        stageSubId = global.stage.connect('after-paint', onFrame);
                    } catch {
                        stageSubId = 0;
                    }
                }
                const pill = findActor(global.stage, a => a.has_style_class_name?.('nomon-island-pill'));
                let allocSubId = 0;
                if (pill) {
                    try {
                        allocSubId = pill.connect('notify::allocation', () => {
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
                    pill,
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
                if (act.pill && act.allocSubId) {
                    try { act.pill.disconnect(act.allocSubId); } catch {}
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
                GLib.file_set_contents(path, JSON.stringify(report, null, 2) + '\n');
                return 'metrics-written';
            },
        };
        'metrics-ready';" >/dev/null
}

metrics_start() {
    shell_eval "globalThis.__nomonMetrics?.start('$1') ?? 'metrics-uninit';" >/dev/null
}

metrics_stop() {
    local eval_out summary
    eval_out="$(shell_eval "globalThis.__nomonMetrics?.stop() ?? '';")"
    summary="$(printf '%s\n' "$eval_out" | sed -nE "s/.*'\"?([^'\"]+)\"?'.*/\1/p" | head -n 1)"
    if [[ -n "$summary" ]]; then
        echo "[metrics] $summary"
    fi
}

metrics_write_report() {
    shell_eval "globalThis.__nomonMetrics?.writeReport('$METRICS_FILE') ?? 'metrics-uninit';" >/dev/null
}

verify_extension_enabled() {
    local state=""
    for _ in $(seq 1 25); do
        local eval_out
        eval_out="$(shell_eval "
            const ext = Main.extensionManager.lookup('$UUID');
            ext ? String(ext.state) : 'MISSING';")"
        state="$(printf '%s\n' "$eval_out" | sed -nE "s/.*'\"?([A-Za-z0-9_]+)\"?'.*/\1/p" | head -n 1)"
        # ExtensionState.ACTIVE === 1
        if [[ "$state" == "1" ]]; then
            printf 'SCENARIO_MODE=%s\nEXTENSION_ENABLED=true\nEXTENSION_STATE=ACTIVE\n' "$MODE" >"$STATUS_FILE"
            echo "[scenario] Extension $UUID is ACTIVE"
            return 0
        fi
        # ExtensionState.ERROR === 3
        if [[ "$state" == "3" ]]; then
            printf 'SCENARIO_MODE=%s\nEXTENSION_ENABLED=false\nEXTENSION_STATE=ERROR\n' "$MODE" >"$STATUS_FILE"
            echo "[scenario] ERROR: Extension $UUID entered ERROR state" >&2
            gnome-extensions info "$UUID" 2>&1 || true
            return 1
        fi
        sleep 0.2
    done

    printf 'SCENARIO_MODE=%s\nEXTENSION_ENABLED=false\nEXTENSION_STATE=%s\n' "$MODE" "${state:-UNKNOWN}" >"$STATUS_FILE"
    echo "[scenario] ERROR: Extension $UUID did not reach ACTIVE state (last state: ${state:-unknown})" >&2
    gnome-extensions info "$UUID" 2>&1 || true
    return 1
}

# --- boot --------------------------------------------------------------------
SHELL_READY=false
for _ in $(seq 1 50); do
    if gdbus introspect --session --dest org.gnome.Shell \
        --object-path /org/gnome/Shell/Extensions >/dev/null 2>&1; then
        SHELL_READY=true
        break
    fi
    sleep 0.3
done

if [[ "$SHELL_READY" != "true" ]]; then
    echo "[scenario] ERROR: Headless GNOME Shell did not become ready on D-Bus." >&2
    exit 1
fi

gnome-extensions enable "$UUID" >/dev/null 2>&1 || true
if ! verify_extension_enabled; then
    exit 1
fi

sleep 1.5
pointer_init
pointer_move 640 500

# --- generic scenario for non-island extensions ------------------------------
if [[ "$MODE" != "island" ]]; then
    shot 01-idle || exit 1

    shell_eval "Main.overview.show(); 'overview-open';" >/dev/null
    sleep 0.9
    shot 02-overview || true
    shell_eval "Main.overview.hide(); 'overview-closed';" >/dev/null
    sleep 0.6

    gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
    exit 0
fi

# --- island-specific scenario ------------------------------------------------
# 1. Idle compact pill
shot 01-idle || exit 1

# 2. Live push notification (single banner)
notify-send "Dynamic Island" "Live push notification verified!" 2>/dev/null || true
sleep 0.7
shot 02-push || true
sleep 5.0

# 3. Overview: island glides to the top-right, search bar stays free
shell_eval "Main.overview.show(); 'overview-open';" >/dev/null
sleep 0.9
shot 03-overview || true
shell_eval "Main.overview.hide(); 'overview-closed';" >/dev/null
sleep 0.9

# 4. Optional system stats (CPU / RAM), then with temperature
set_pref "set_boolean('show-system-stats', true)"
sleep 3.2
shot 04-stats || true
set_pref "set_boolean('stats-show-temperature', true)"
sleep 3.2
shot 05-stats-temperature || true
set_pref "set_boolean('stats-show-temperature', false)"
sleep 1.0

# 5. Real pointer interaction: hover opens the island, clicking "System" opens Quick Settings
PILL_POS="$(actor_center "a.visible && a.has_style_class_name?.('nomon-island-pill')")"
if [[ -n "${PILL_POS:-}" ]]; then
    read -r PX PY <<<"$PILL_POS"
    echo "[scenario] Island pill center: $PX $PY"
    pointer_move "$PX" "$PY"
else
    echo "[scenario] Island pill center fallback: 640 26"
    pointer_move 640 26
fi
sleep 1.0
shot 06-hover-expanded || exit 1

# Locate the Quick Settings / System action button reliably on GNOME Shell 50
SYSTEM_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-action-btn') && find(a, c => c.text === 'System' || c.get_text?.() === 'System' || c.icon_name === 'emblem-system-symbolic' || c.get_icon_name?.() === 'emblem-system-symbolic')")"

if [[ -z "${SYSTEM_POS:-}" ]]; then
    # Fallback: last visible action button inside the expanded header actions container
    SYSTEM_POS="$(shell_eval "
        const find = (a, f) => {
            if (!a) return null;
            if (f(a)) return a;
            for (const c of (a.get_children?.() ?? [])) {
                const r = find(c, f);
                if (r) return r;
            }
            return null;
        };
        const actions = find(global.stage, a => a.visible && a.has_style_class_name?.('nomon-island-header-actions'));
        const btns = (actions?.get_children?.() ?? []).filter(c => c.visible && c.has_style_class_name?.('nomon-island-action-btn'));
        const target = btns.length > 0 ? btns[btns.length - 1] : Main.panel?.statusArea?.quickSettings?.container;
        if (!target) { 'none'; } else {
            const [x, y] = target.get_transformed_position();
            const [w, h] = target.get_transformed_size();
            \`\${Math.round(x + w / 2)} \${Math.round(y + h / 2)}\`;
        }" | parse_eval_coords)"
fi

echo "[scenario] System button center: ${SYSTEM_POS:-not-found}"
if [[ -z "${SYSTEM_POS:-}" ]]; then
    echo "[scenario] ERROR: Failed to locate System / Quick Settings button." >&2
    exit 1
fi

read -r SX SY <<<"$SYSTEM_POS"
pointer_move "$SX" "$SY"
sleep 0.3
pointer_click
sleep 1.0
shot 07-quicksettings-click || exit 1
shell_eval "Main.panel.statusArea.quickSettings.menu.close(false); 'qs-closed';" >/dev/null

pointer_move 640 600
sleep 1.2

# 5b. Animation smoothness measurement across compact -> expanded -> overview -> compact
metrics_init
SMOOTH_PILL_POS="$(actor_center "a.visible && a.has_style_class_name?.('nomon-island-pill')")"
if [[ -n "${SMOOTH_PILL_POS:-}" ]]; then
    read -r SPX SPY <<<"$SMOOTH_PILL_POS"
else
    SPX=640
    SPY=26
fi

metrics_start "compact-to-expanded"
pointer_move "$SPX" "$SPY"
sleep 0.8
metrics_stop

metrics_start "expanded-to-overview"
shell_eval "Main.overview.show(); 'overview-open';" >/dev/null
sleep 0.9
metrics_stop

metrics_start "overview-to-compact"
shell_eval "Main.overview.hide(); 'overview-closed';" >/dev/null
pointer_move 640 600
sleep 0.9
metrics_stop

metrics_write_report

# 6. Fullscreen: island tucks away, pushing the pointer to the top edge drops it in
cat >"$FULLSCREEN_APP" <<'EOF'
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: 'local.nomon.TestFullscreen'});
app.connect('activate', () => {
    const win = new Gtk.ApplicationWindow({application: app, title: 'fullscreen-test'});
    const css = new Gtk.CssProvider();
    css.load_from_string('window { background: #f2f2f2; }');
    Gtk.StyleContext.add_provider_for_display(win.get_display(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
    win.fullscreen();
    win.present();
});
app.run([]);
EOF

WAYLAND_NAME="$(grep -oE "Using Wayland display name '[^']+'" "$LOG_FILE" | tail -n 1 | sed -E "s/.*'([^']+)'/\1/")"
echo "[scenario] Wayland display: ${WAYLAND_NAME:-unknown}"
WAYLAND_DISPLAY="$WAYLAND_NAME" GDK_BACKEND=wayland gjs -m "$FULLSCREEN_APP" >/dev/null 2>&1 &
FS_PID=$!
sleep 3.0
shot 08-fullscreen-hidden || true

pointer_move 640 300
sleep 0.3
pointer_move 640 2
sleep 0.2
pointer_push_up
sleep 0.9
shot 09-fullscreen-edge-reveal || true

gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
