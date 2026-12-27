#!/usr/bin/env bash
# Visual smoke + multi-window stress scenario for the Nomon Inset extension.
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
DEMO_APP_3="$OUT_DIR/inset-demo-window-3.js"
DEMO_APP_4="$OUT_DIR/inset-demo-window-4.js"
DEMO_PID_1=0
DEMO_PID_2=0
DEMO_PID_3=0
DEMO_PID_4=0

inset_cleanup() {
    for pid in "$DEMO_PID_1" "$DEMO_PID_2" "$DEMO_PID_3" "$DEMO_PID_4"; do
        if [[ "$pid" != "0" ]]; then
            kill "$pid" 2>/dev/null || true
        fi
    done
    rm -f "$DEMO_APP_1" "$DEMO_APP_2" "$DEMO_APP_3" "$DEMO_APP_4"
}
visual_register_cleanup inset_cleanup

visual_harness_init "$UUID" "$OUT_DIR" "$LOG_FILE" "$MODE" \
    "01-idle.png 02-padded-window.png 03-auto-tile.png 04-auto-tile-4win.png 05-auto-tile-after-close.png" "true" || exit 1

write_demo_app() {
    local out_path="$1"
    local app_id="$2"
    local title="$3"
    local width="$4"
    local height="$5"
    local bg="$6"
    local start_max="${7:-false}"
    cat >"$out_path" <<EOF
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: '$app_id'});
app.connect('activate', () => {
    const win = new Gtk.ApplicationWindow({
        application: app,
        title: '$title',
        default_width: $width,
        default_height: $height,
    });
    const css = new Gtk.CssProvider();
    css.load_from_string('window { background: $bg; color: #f5f5f7; }');
    Gtk.StyleContext.add_provider_for_display(
        win.get_display(),
        css,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
    );
    if ($start_max)
        win.maximize();
    win.present();
});
app.run([]);
EOF
}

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
            const monScale = (mon && Number.isFinite(mon.geometry_scale) && mon.geometry_scale > 0)
                ? mon.geometry_scale
                : 1;
            const stageScale = globalThis.St?.ThemeContext?.get_for_stage?.(global.stage)?.scale_factor;
            const scale = (Number.isFinite(stageScale) && stageScale > 0)
                ? Math.min(stageScale, monScale)
                : monScale;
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

verify_tiled_non_overlapping() {
    local expected_count="$1"
    local expect_zero_outer="$2"
    local label="$3"
    local eval_out result
    eval_out="$(shell_eval_checked "verify_tiled_${label}" "
        (() => {
            const wins = global.get_window_actors()
                .map(a => a.meta_window)
                .filter(w => w && (w.get_title?.() ?? '').startsWith('inset-visual-test'));
            if (wins.length !== $expected_count)
                return 'ERR:count=' + wins.length + '!=$expected_count';
            const rects = [];
            for (const w of wins) {
                if (w.maximized_horizontally || w.maximized_vertically || (w.is_maximized?.() ?? false))
                    return 'ERR:maximized:' + w.get_title();
                const monIdx = w.get_monitor();
                const wa = Main.layoutManager.getWorkAreaForMonitor(monIdx);
                const fr = w.get_frame_rect();
                if (!wa || !fr || fr.width <= 0 || fr.height <= 0)
                    return 'ERR:bad-rect:' + w.get_title();
                const tol = 4;
                if (fr.x < wa.x - tol || fr.y < wa.y - tol
                    || fr.x + fr.width > wa.x + wa.width + tol
                    || fr.y + fr.height > wa.y + wa.height + tol) {
                    return 'ERR:out-of-workarea:' + w.get_title() + ':' + fr.x + ',' + fr.y + ',' + fr.width + 'x' + fr.height;
                }
                rects.push({title: w.get_title(), x: fr.x, y: fr.y, w: fr.width, h: fr.height, wa});
            }
            for (let i = 0; i < rects.length; i++) {
                for (let j = i + 1; j < rects.length; j++) {
                    const a = rects[i];
                    const b = rects[j];
                    const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
                    const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
                    if (ox > 2 && oy > 2)
                        return 'ERR:overlap:' + a.title + '+' + b.title + ':' + ox + 'x' + oy;
                }
            }
            if ($expect_zero_outer) {
                const minLeft = Math.min(...rects.map(r => r.x - r.wa.x));
                const minTop = Math.min(...rects.map(r => r.y - r.wa.y));
                if (Math.abs(minLeft) > 4 || Math.abs(minTop) > 4)
                    return 'ERR:nonzero-outer:' + minLeft + ',' + minTop;
            } else {
                const minLeft = Math.min(...rects.map(r => r.x - r.wa.x));
                const minTop = Math.min(...rects.map(r => r.y - r.wa.y));
                if (minLeft <= 0 || minTop <= 0)
                    return 'ERR:missing-outer-gap:' + minLeft + ',' + minTop;
            }
            return 'OK:' + rects.map(r => r.title + '=' + r.x + ',' + r.y + ',' + r.w + 'x' + r.h).join('|');
        })();")" || return 1

    result="$(printf '%s\n' "$eval_out" | sed -nE "s/^\(true,[[:space:]]*['\"]{0,2}([^'\"]+)['\"]{0,2}\)[[:space:]]*$/\1/p" | head -n 1)"
    echo "[scenario] Tiled check ($label): ${result:-<empty>}"
    if [[ "$result" != OK:* ]]; then
        echo "[scenario] ERROR: Tiled check failed for $label (${result:-$eval_out})" >&2
        return 1
    fi
    return 0
}

# 1. Idle desktop verification with Nomon Inset enabled
shot 01-idle || exit 1
metrics_init || exit 1

write_demo_app "$DEMO_APP_1" "local.nomon.TestInsetWindowOne"   "inset-visual-test-1" 640 420 "#1c1c1e" "true"
write_demo_app "$DEMO_APP_2" "local.nomon.TestInsetWindowTwo"   "inset-visual-test-2" 560 380 "#262932" "false"
write_demo_app "$DEMO_APP_3" "local.nomon.TestInsetWindowThree" "inset-visual-test-3" 520 360 "#1f2a38" "false"
write_demo_app "$DEMO_APP_4" "local.nomon.TestInsetWindowFour"  "inset-visual-test-4" 540 360 "#2d2438" "true"

WAYLAND_NAME="$(grep -oE "Using Wayland display name '[^']+'" "$LOG_FILE" | tail -n 1 | sed -E "s/.*'([^']+)'/\1/")"
echo "[scenario] Wayland display: ${WAYLAND_NAME:-unknown}"

# 2. Launch maximized window 1 to verify auto-pad-maximize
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

# 3. Launch window 2 and enable auto-tile
WAYLAND_DISPLAY="$WAYLAND_NAME" GDK_BACKEND=wayland gjs -m "$DEMO_APP_2" >/dev/null 2>&1 &
DEMO_PID_2=$!
sleep 2.0

WINDOW_COUNT="$(count_inset_windows)" || exit 1
echo "[scenario] Inset test windows detected after second launch: ${WINDOW_COUNT:-0}"
if [[ -z "$WINDOW_COUNT" || "$WINDOW_COUNT" -lt 2 ]]; then
    echo "[scenario] ERROR: Expected at least 2 inset test windows for multi-window tiling, detected ${WINDOW_COUNT:-0}." >&2
    exit 1
fi

metrics_start "auto-tile-enable" || exit 1
set_pref "set_boolean('auto-tile', true)" || exit 1
sleep 1.2
metrics_stop || exit 1
shot 03-auto-tile || exit 1
verify_tiled_non_overlapping 2 false "2win" || exit 1

# 4. Stress test: launch window 3 (normal) and window 4 (starts maximized!) with auto-tile already ON
WAYLAND_DISPLAY="$WAYLAND_NAME" GDK_BACKEND=wayland gjs -m "$DEMO_APP_3" >/dev/null 2>&1 &
DEMO_PID_3=$!
sleep 1.2
WAYLAND_DISPLAY="$WAYLAND_NAME" GDK_BACKEND=wayland gjs -m "$DEMO_APP_4" >/dev/null 2>&1 &
DEMO_PID_4=$!
sleep 2.0
shot 04-auto-tile-4win || exit 1
verify_tiled_non_overlapping 4 false "4win" || exit 1

# 5. Toggle inset-enabled OFF -> 0 outer gaps, then back ON -> margins restored
set_pref "set_boolean('inset-enabled', false)" || exit 1
sleep 0.9
verify_tiled_non_overlapping 4 true "4win-inset-off" || exit 1

set_pref "set_boolean('inset-enabled', true)" || exit 1
sleep 0.9
verify_tiled_non_overlapping 4 false "4win-inset-on" || exit 1

# 6. Close 2 windows and confirm the remaining 2 rebalance with zero overlap
kill "$DEMO_PID_3" "$DEMO_PID_4" 2>/dev/null || true
DEMO_PID_3=0
DEMO_PID_4=0
sleep 1.5
shot 05-auto-tile-after-close || exit 1
verify_tiled_non_overlapping 2 false "2win-after-close" || exit 1

# 7. Gap rebalance
metrics_start "gap-rebalance" || exit 1
set_pref "set_int('side-gap', 24)" || exit 1
sleep 0.6
set_pref "reset('side-gap')" || exit 1
sleep 0.6
metrics_stop || exit 1

metrics_write_report || exit 1

# Exercise auto-tile disable outside frame metrics
set_pref "set_boolean('auto-tile', false)" || exit 1
sleep 0.5

gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
