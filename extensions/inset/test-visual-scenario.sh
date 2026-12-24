#!/usr/bin/env bash
# Lightweight visual smoke scenario for the Nomon Inset extension.
# Executed INSIDE an isolated dbus session by scripts/test-visual.sh.
set -uo pipefail

UUID="$1"
OUT_DIR="$2"
LOG_FILE="$3"
MODE="${4:-inset}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

# shellcheck source=../../scripts/visual-scenario.sh
source "$ROOT_DIR/scripts/visual-scenario.sh"

DEMO_APP_1="$OUT_DIR/inset-demo-window-1.js"
DEMO_APP_2="$OUT_DIR/inset-demo-window-2.js"
DEMO_PID_1=0
DEMO_PID_2=0

inset_cleanup() {
    [[ "$DEMO_PID_1" != "0" ]] && kill "$DEMO_PID_1" 2>/dev/null || true
    [[ "$DEMO_PID_2" != "0" ]] && kill "$DEMO_PID_2" 2>/dev/null || true
    rm -f "$DEMO_APP_1" "$DEMO_APP_2"
}
visual_register_cleanup inset_cleanup

visual_harness_init "$UUID" "$OUT_DIR" "$LOG_FILE" "$MODE" \
    "01-idle.png 02-padded-window.png 03-auto-tile.png" "true" || exit 1

count_inset_windows() {
    local eval_out
    eval_out="$(shell_eval_checked "verify_inset_window" "
        (() => {
            const wins = global.get_window_actors()
                .map(a => a.meta_window)
                .filter(w => w && (w.get_title?.() ?? '').startsWith('inset-visual-test'));
            return String(wins.length);
        })();")" || return 1
    printf '%s\n' "$eval_out" | sed -nE "s/.*'\"?([0-9]+)\"?'.*/\1/p" | head -n 1
}

verify_padded_window_geometry() {
    local eval_out result
    eval_out="$(shell_eval_checked "verify_padded_window_geometry" "
        (() => {
            const w = global.get_window_actors()
                .map(a => a.meta_window)
                .find(win => win && (win.get_title?.() ?? '') === 'inset-visual-test-1');
            if (!w) return 'ERR:missing-window';
            const isMax = typeof w.is_maximized === 'function'
                ? Boolean(w.is_maximized())
                : Boolean(w.maximized_horizontally && w.maximized_vertically);
            if (isMax) return 'ERR:still-maximized';
            if (w.maximized_horizontally || w.maximized_vertically)
                return 'ERR:partially-maximized';
            const monIdx = w.get_monitor();
            const wa = Main.layoutManager.getWorkAreaForMonitor(monIdx);
            const fr = w.get_frame_rect();
            if (!wa || !fr || fr.width <= 0 || fr.height <= 0)
                return 'ERR:invalid-geometry';
            const ext = Main.extensionManager.lookup('$UUID');
            const settings = ext?.stateObj?.getSettings?.();
            if (!settings) return 'ERR:missing-settings';
            const mon = Main.layoutManager.monitors?.[monIdx];
            const scale = (mon && Number.isFinite(mon.geometry_scale) && mon.geometry_scale > 0)
                ? mon.geometry_scale
                : 1;
            const expectedTop = Math.round(settings.get_int('top-gap') * scale);
            const expectedBottom = Math.round(settings.get_int('bottom-gap') * scale);
            const expectedSide = Math.round(settings.get_int('side-gap') * scale);
            const tol = Math.round(4 * scale);
            const left = fr.x - wa.x;
            const top = fr.y - wa.y;
            const right = (wa.x + wa.width) - (fr.x + fr.width);
            const bottom = (wa.y + wa.height) - (fr.y + fr.height);
            const detail = 'frame=' + fr.x + ',' + fr.y + ',' + fr.width + 'x' + fr.height
                + ' workarea=' + wa.x + ',' + wa.y + ',' + wa.width + 'x' + wa.height
                + ' margins=L' + left + ',T' + top + ',R' + right + ',B' + bottom
                + ' expected=L' + expectedSide + ',T' + expectedTop + ',R' + expectedSide + ',B' + expectedBottom;
            const ok = left > 0 && top > 0 && right > 0 && bottom > 0
                && Math.abs(left - expectedSide) <= tol
                && Math.abs(right - expectedSide) <= tol
                && Math.abs(top - expectedTop) <= tol
                && Math.abs(bottom - expectedBottom) <= tol;
            return (ok ? 'OK:' : 'ERR:bad-margins:') + detail;
        })();")" || return 1

    result="$(printf '%s\n' "$eval_out" | sed -nE "s/^\(true,[[:space:]]*['\"]{0,2}([^'\"]+)['\"]{0,2}\)[[:space:]]*$/\1/p" | head -n 1)"
    echo "[scenario] Padded window geometry: ${result:-<empty>}"
    if [[ "$result" != OK:* ]]; then
        echo "[scenario] ERROR: Auto-pad-maximize geometry check failed (${result:-$eval_out})" >&2
        return 1
    fi
    return 0
}

# 1. Idle desktop verification with Nomon Inset enabled
shot 01-idle || exit 1
metrics_init || exit 1

# 2. Spawn first lightweight GTK 4 window and maximize it to exercise auto-pad-maximize
cat >"$DEMO_APP_1" <<'EOF'
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: 'local.nomon.TestInsetWindowOne'});
app.connect('activate', () => {
    const win = new Gtk.ApplicationWindow({
        application: app,
        title: 'inset-visual-test-1',
        default_width: 640,
        default_height: 420,
    });
    const css = new Gtk.CssProvider();
    css.load_from_string('window { background: #1c1c1e; color: #f5f5f7; }');
    Gtk.StyleContext.add_provider_for_display(
        win.get_display(),
        css,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
    );
    win.maximize();
    win.present();
});
app.run([]);
EOF

cat >"$DEMO_APP_2" <<'EOF'
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: 'local.nomon.TestInsetWindowTwo'});
app.connect('activate', () => {
    const win = new Gtk.ApplicationWindow({
        application: app,
        title: 'inset-visual-test-2',
        default_width: 560,
        default_height: 380,
    });
    const css = new Gtk.CssProvider();
    css.load_from_string('window { background: #262932; color: #f5f5f7; }');
    Gtk.StyleContext.add_provider_for_display(
        win.get_display(),
        css,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
    );
    win.present();
});
app.run([]);
EOF

WAYLAND_NAME="$(grep -oE "Using Wayland display name '[^']+'" "$LOG_FILE" | tail -n 1 | sed -E "s/.*'([^']+)'/\1/")"
echo "[scenario] Wayland display: ${WAYLAND_NAME:-unknown}"
WAYLAND_DISPLAY="$WAYLAND_NAME" GDK_BACKEND=wayland gjs -m "$DEMO_APP_1" >/dev/null 2>&1 &
DEMO_PID_1=$!
sleep 2.5

WINDOW_COUNT="$(count_inset_windows)" || exit 1
echo "[scenario] Inset test windows detected after first launch: ${WINDOW_COUNT:-0}"
if [[ -z "$WINDOW_COUNT" || "$WINDOW_COUNT" -lt 1 ]]; then
    echo "[scenario] ERROR: Expected at least 1 inset test window, detected ${WINDOW_COUNT:-0}." >&2
    exit 1
fi
shot 02-padded-window || exit 1
verify_padded_window_geometry || exit 1

# 3. Spawn a second window so multi-window BSP auto-tiling and WindowMotionService animations execute
WAYLAND_DISPLAY="$WAYLAND_NAME" GDK_BACKEND=wayland gjs -m "$DEMO_APP_2" >/dev/null 2>&1 &
DEMO_PID_2=$!
sleep 2.0

WINDOW_COUNT="$(count_inset_windows)" || exit 1
echo "[scenario] Inset test windows detected after second launch: ${WINDOW_COUNT:-0}"
if [[ -z "$WINDOW_COUNT" || "$WINDOW_COUNT" -lt 2 ]]; then
    echo "[scenario] ERROR: Expected at least 2 inset test windows for multi-window tiling, detected ${WINDOW_COUNT:-0}." >&2
    exit 1
fi

# 4. Measure frame times across auto-tile enable and gap rebalance
metrics_start "auto-tile-enable" || exit 1
set_pref "set_boolean('auto-tile', true)" || exit 1
sleep 1.0
metrics_stop || exit 1
shot 03-auto-tile || exit 1

metrics_start "gap-rebalance" || exit 1
set_pref "set_int('side-gap', 24)" || exit 1
sleep 0.6
set_pref "set_int('side-gap', 12)" || exit 1
sleep 0.6
metrics_stop || exit 1

metrics_write_report || exit 1

# Exercise auto-tile disable outside frame metrics (tears down listeners without moving windows)
set_pref "set_boolean('auto-tile', false)" || exit 1
sleep 0.5

gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
