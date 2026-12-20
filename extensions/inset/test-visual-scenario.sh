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

DEMO_APP="$OUT_DIR/inset-demo-window.js"
DEMO_PID=0

inset_cleanup() {
    [[ "$DEMO_PID" != "0" ]] && kill "$DEMO_PID" 2>/dev/null || true
    rm -f "$DEMO_APP"
}
visual_register_cleanup inset_cleanup

visual_harness_init "$UUID" "$OUT_DIR" "$LOG_FILE" "$MODE" \
    "01-idle.png 02-padded-window.png 03-auto-tile.png" "false" || exit 1

# 1. Idle desktop verification with Nomon Inset enabled
shot 01-idle || exit 1

# 2. Spawn a lightweight GTK 4 window and maximize it to exercise auto-pad-maximize
cat >"$DEMO_APP" <<'EOF'
import Gtk from 'gi://Gtk?version=4.0';
const app = new Gtk.Application({application_id: 'local.nomon.TestInsetWindow'});
app.connect('activate', () => {
    const win = new Gtk.ApplicationWindow({
        application: app,
        title: 'inset-visual-test',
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

WAYLAND_NAME="$(grep -oE "Using Wayland display name '[^']+'" "$LOG_FILE" | tail -n 1 | sed -E "s/.*'([^']+)'/\1/")"
echo "[scenario] Wayland display: ${WAYLAND_NAME:-unknown}"
WAYLAND_DISPLAY="$WAYLAND_NAME" GDK_BACKEND=wayland gjs -m "$DEMO_APP" >/dev/null 2>&1 &
DEMO_PID=$!
sleep 2.5

WINDOW_COUNT="$(shell_eval_checked "verify_inset_window" "
    (() => {
        const wins = global.get_window_actors()
            .map(a => a.meta_window)
            .filter(w => w && w.get_title?.() === 'inset-visual-test');
        return String(wins.length);
    })();")" || exit 1
echo "[scenario] Inset test windows detected: $WINDOW_COUNT"
shot 02-padded-window || exit 1

# 3. Toggle auto-tile mode and verify layout recalculation without errors
set_pref "set_boolean('auto-tile', true)" || exit 1
sleep 1.0
shot 03-auto-tile || exit 1
set_pref "set_boolean('auto-tile', false)" || exit 1
sleep 0.5

gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
