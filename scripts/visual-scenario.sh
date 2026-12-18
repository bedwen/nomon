#!/usr/bin/env bash
# Scenario executed INSIDE an isolated dbus session by scripts/test-visual.sh.
# It drives a headless GNOME Shell with real (virtual) pointer input and
# captures screenshots after each interaction.
set -uo pipefail

UUID="$1"
OUT_DIR="$2"
LOG_FILE="$3"
FULLSCREEN_APP="$OUT_DIR/fullscreen-window.js"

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
    gdbus call --session --dest org.gnome.Shell.Screenshot \
        --object-path /org/gnome/Shell/Screenshot \
        --method org.gnome.Shell.Screenshot.Screenshot \
        false false "$OUT_DIR/$1.png" >/dev/null 2>&1 || true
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
        imports.gi.GLib;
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
actor_center() {
    local result
    result="$(shell_eval "
        const find = (a, f) => {
            if (f(a)) return a;
            for (const c of a.get_children()) { const r = find(c, f); if (r) return r; }
            return null;
        };
        const target = find(global.stage, a => $1);
        if (!target) { 'none'; } else {
            const [x, y] = target.get_transformed_position();
            const [w, h] = target.get_transformed_size();
            \`\${Math.round(x + w / 2)} \${Math.round(y + h / 2)}\`;
        }")"
    echo "$result" | sed -nE "s/.*'([0-9-]+ [0-9-]+)'.*/\1/p"
}

set_pref() {
    shell_eval "
        Main.extensionManager.lookup('$UUID').stateObj.getSettings().$1;
        'pref-set';" >/dev/null
}

# --- boot --------------------------------------------------------------------
for _ in $(seq 1 40); do
    if gdbus introspect --session --dest org.gnome.Shell \
        --object-path /org/gnome/Shell/Extensions >/dev/null 2>&1; then
        break
    fi
    sleep 0.3
done

gnome-extensions enable "$UUID" >/dev/null 2>&1 || true
sleep 2.0
pointer_init
pointer_move 640 500

# 1. Idle compact pill
shot 01-idle

# 2. Live push notification (single banner)
notify-send "Dynamic Island" "Live push notification verified!" 2>/dev/null || true
sleep 0.7
shot 02-push
sleep 5.0

# 3. Overview: island glides to the top-right, search bar stays free
shell_eval "Main.overview.show(); 'overview-open';" >/dev/null
sleep 0.9
shot 03-overview
shell_eval "Main.overview.hide(); 'overview-closed';" >/dev/null
sleep 0.9

# 4. Optional system stats (CPU / RAM), then with temperature
set_pref "set_boolean('show-system-stats', true)"
sleep 3.2
shot 04-stats
set_pref "set_boolean('stats-show-temperature', true)"
sleep 3.2
shot 05-stats-temperature
set_pref "set_boolean('stats-show-temperature', false)"
sleep 1.0

# 5. Real pointer interaction: hover opens the island, clicking "System" opens Quick Settings
pointer_move 640 26
sleep 1.0
shot 06-hover-expanded

SYSTEM_POS="$(actor_center "a.has_style_class_name?.('nomon-island-action-btn') && find(a, l => l.text === 'System')")"
echo "[scenario] System button center: ${SYSTEM_POS:-not-found}"
if [[ -n "${SYSTEM_POS:-}" ]]; then
    read -r SX SY <<<"$SYSTEM_POS"
    pointer_move "$SX" "$SY"
    sleep 0.3
    pointer_click
    sleep 1.0
    shot 07-quicksettings-click
    shell_eval "Main.panel.statusArea.quickSettings.menu.close(false); 'qs-closed';" >/dev/null
fi
pointer_move 640 600
sleep 1.2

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
shot 08-fullscreen-hidden

pointer_move 640 300
sleep 0.3
pointer_move 640 2
sleep 0.2
pointer_push_up
sleep 0.9
shot 09-fullscreen-edge-reveal

gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
