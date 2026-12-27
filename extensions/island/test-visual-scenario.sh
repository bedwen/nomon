#!/usr/bin/env bash
# Visual test scenario for the Dynamic Island extension.
# Executed INSIDE an isolated dbus session by scripts/test-visual.sh.
set -uo pipefail

UUID="$1"
OUT_DIR="$2"
LOG_FILE="$3"
MODE="${4:-island}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

# shellcheck source=../../scripts/visual-scenario.sh
source "$ROOT_DIR/scripts/visual-scenario.sh"

FULLSCREEN_APP="$OUT_DIR/fullscreen-window.js"
FS_PID=0

island_cleanup() {
    if [[ "$FS_PID" != "0" ]]; then
        kill "$FS_PID" 2>/dev/null || true
    fi
    rm -f "$FULLSCREEN_APP"
}
visual_register_cleanup island_cleanup

visual_harness_init "$UUID" "$OUT_DIR" "$LOG_FILE" "$MODE" \
    "01-idle.png 02-push.png 06-click-expanded.png 06b-workspace-switch.png 06c-mid-collapse.png 06d-edit-mode.png 06e-customized-pill.png 07-quicksettings-click.png" "true" || exit 1

# 1. Idle compact pill and workspace badge verification
shot 01-idle || exit 1

BADGE_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-workspace-badge')")"
echo "[scenario] Compact workspace badge center: ${BADGE_POS:-not-found}"
if [[ -z "${BADGE_POS:-}" ]]; then
    echo "[scenario] ERROR: Compact workspace badge (.nomon-island-workspace-badge) not visible in idle state." >&2
    exit 1
fi

metrics_init "nomon-island-pill" || exit 1

# 2. Live push notification (single banner)
metrics_start "notification-banner-show" || exit 1
if command -v notify-send >/dev/null 2>&1; then
    notify-send "Dynamic Island" "Live push notification verified!" || exit 1
else
    gdbus call --session \
        --dest org.freedesktop.Notifications \
        --object-path /org/freedesktop/Notifications \
        --method org.freedesktop.Notifications.Notify \
        "Dynamic Island" 0 "" "Dynamic Island" "Live push notification verified!" "[]" "{}" 5000 >/dev/null || exit 1
fi
sleep 0.7
metrics_stop || exit 1
shot 02-push || exit 1
sleep 5.0

# 3. Overview: island glides to the top-right, search bar stays free
shell_eval_checked "overview_show" "Main.overview.show(); 'overview-open';" >/dev/null || true
sleep 0.9
shot 03-overview || true
shell_eval_checked "overview_hide" "Main.overview.hide(); 'overview-closed';" >/dev/null || true
sleep 0.9

# 4. Optional system stats (CPU / RAM), then with temperature
set_pref "set_boolean('show-system-stats', true)" || true
sleep 3.2
shot 04-stats || true
set_pref "set_boolean('stats-show-temperature', true)" || true
sleep 3.2
shot 05-stats-temperature || true
set_pref "set_boolean('stats-show-temperature', false)" || true
sleep 1.0

# 5. Real pointer interaction: hovering keeps pill compact, clicking opens expanded view
PILL_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-info')")"
if [[ -z "${PILL_POS:-}" ]]; then
    PILL_POS="$(actor_center "a.visible && a.has_style_class_name?.('nomon-island-pill')")"
fi
if [[ -n "${PILL_POS:-}" ]]; then
    read -r PX PY <<<"$PILL_POS"
    echo "[scenario] Island pill click target center: $PX $PY"
    pointer_move "$PX" "$PY"
else
    echo "[scenario] Island pill center fallback: 640 26"
    pointer_move 640 26
fi
sleep 0.6
HOVER_ROW_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-workspace-row')")"
if [[ -n "${HOVER_ROW_POS:-}" ]]; then
    echo "[scenario] ERROR: Island auto-expanded on hover while expand-on-hover defaults to false." >&2
    exit 1
fi
pointer_click
sleep 1.0
shot 06-click-expanded || exit 1

# 5a-height. Verify simplified idle expanded island stays compact (< 320px)
IDLE_EXPANDED_HEIGHT="$(shell_eval_checked "idle_expanded_height" "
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
        const pill = find(global.stage, a => a.visible && a.has_style_class_name?.('nomon-island-pill'));
        if (!pill) return '0';
        const [, h] = pill.get_transformed_size();
        return String(Math.round(h));
    })();" | grep -oE '[0-9]+' | tail -n 1)"
echo "[scenario] Idle expanded island height: ${IDLE_EXPANDED_HEIGHT:-unknown}px"
if [[ -n "${IDLE_EXPANDED_HEIGHT:-}" && "$IDLE_EXPANDED_HEIGHT" -ge 320 ]]; then
    echo "[scenario] ERROR: Idle expanded island height (${IDLE_EXPANDED_HEIGHT}px) exceeds 320px simplification budget." >&2
    exit 1
fi

# 5a. Expanded workspace switcher verification: assert row/pills, switch to workspace 2, restore workspace 1
shell_eval_checked "ensure_two_workspaces" "
    (() => {
        const wm = global.workspace_manager;
        while (wm.get_n_workspaces() < 2)
            wm.append_new_workspace(false, global.get_current_time());
        return String(wm.get_n_workspaces());
    })();" >/dev/null || exit 1
sleep 0.3

WS_ROW_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-workspace-row')")"
echo "[scenario] Expanded workspace row center: ${WS_ROW_POS:-not-found}"
if [[ -z "${WS_ROW_POS:-}" ]]; then
    echo "[scenario] ERROR: Expanded workspace row (.nomon-island-workspace-row) not rendered." >&2
    exit 1
fi

WS_PILL2_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-workspace-pill') && (a.label === '2' || a.get_label?.() === '2')")"
echo "[scenario] Workspace pill 2 center: ${WS_PILL2_POS:-not-found}"
if [[ -z "${WS_PILL2_POS:-}" ]]; then
    echo "[scenario] ERROR: Workspace pill 2 (.nomon-island-workspace-pill) not rendered." >&2
    exit 1
fi

read -r W2X W2Y <<<"$WS_PILL2_POS"
pointer_move "$W2X" "$W2Y"
sleep 0.2
pointer_click
sleep 0.5

ACTIVE_WS_OUT="$(shell_eval_checked "verify_workspace_index_1" "String(global.workspace_manager.get_active_workspace_index());")" || exit 1
if [[ "$ACTIVE_WS_OUT" != *"'1'"* && "$ACTIVE_WS_OUT" != *'"1"'* ]]; then
    echo "[scenario] ERROR: Expected active workspace index 1 after clicking pill 2, got: $ACTIVE_WS_OUT" >&2
    exit 1
fi
shot 06b-workspace-switch || exit 1

shell_eval_checked "restore_workspace_0" "
    (() => {
        const ws = global.workspace_manager.get_workspace_by_index(0);
        if (ws)
            ws.activate(global.get_current_time());
        return String(global.workspace_manager.get_active_workspace_index());
    })();" >/dev/null || exit 1
sleep 0.4

# Locate the Quick Settings / System icon button reliably on GNOME Shell 50
SYSTEM_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-icon-btn') && (a.accessible_name === 'Open Quick Settings' || a.get_accessible_name?.() === 'Open Quick Settings' || find(a, c => c.icon_name === 'emblem-system-symbolic' || c.get_icon_name?.() === 'emblem-system-symbolic'))")"

if [[ -z "${SYSTEM_POS:-}" ]]; then
    # Fallback: last visible icon button inside the expanded header actions container
    SYSTEM_POS="$(shell_eval "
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
            const actions = find(global.stage, a => a.visible && a.has_style_class_name?.('nomon-island-header-actions'));
            const btns = (actions?.get_children?.() ?? []).filter(c => c.visible && c.has_style_class_name?.('nomon-island-icon-btn'));
            const target = btns.length > 0 ? btns[btns.length - 1] : Main.panel?.statusArea?.quickSettings?.container;
            if (!target) return 'none';
            const [x, y] = target.get_transformed_position();
            const [w, h] = target.get_transformed_size();
            return Math.round(x + w / 2) + ' ' + Math.round(y + h / 2);
        })();" | parse_eval_coords)"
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
shell_eval_checked "qs_close" "Main.panel.statusArea.quickSettings.menu.close(false); 'qs-closed';" >/dev/null || true

pointer_move 640 600
sleep 1.2

# 5b. Animation smoothness measurement across compact -> expanded -> overview -> compact
SMOOTH_PILL_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-clock')")"
if [[ -z "${SMOOTH_PILL_POS:-}" ]]; then
    SMOOTH_PILL_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-info')")"
fi
if [[ -z "${SMOOTH_PILL_POS:-}" ]]; then
    SMOOTH_PILL_POS="$(actor_center "a.visible && a.has_style_class_name?.('nomon-island-pill')")"
fi
if [[ -n "${SMOOTH_PILL_POS:-}" ]]; then
    read -r SPX SPY <<<"$SMOOTH_PILL_POS"
else
    SPX=640
    SPY=26
fi

metrics_start "compact-to-expanded" || exit 1
pointer_move "$SPX" "$SPY"
sleep 0.1
pointer_click
sleep 0.8
metrics_stop || exit 1

metrics_start "expanded-to-overview" || exit 1
shell_eval_checked "metrics_overview_show" "Main.overview.show(); 'overview-open';" >/dev/null || exit 1
sleep 0.9
metrics_stop || exit 1

metrics_start "overview-to-compact" || exit 1
shell_eval_checked "metrics_overview_hide" "Main.overview.hide(); 'overview-closed';" >/dev/null || exit 1
pointer_move 640 600
sleep 0.9
metrics_stop || exit 1

# 5c. Outside-click collapse smoothness measurement (clean window with no synchronous screenshot stalls)
pointer_move "$SPX" "$SPY"
sleep 0.1
pointer_click
sleep 0.7
pointer_move 640 600
sleep 0.1
metrics_start "expanded-to-compact" || exit 1
pointer_click
sleep 0.8
metrics_stop || exit 1

OUTSIDE_COLLAPSE_ROW="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-workspace-row')")"
if [[ -n "${OUTSIDE_COLLAPSE_ROW:-}" ]]; then
    echo "[scenario] ERROR: Expanded island failed to collapse on outside click." >&2
    exit 1
fi

# 5c-shot. Capture mid-collapse screenshot (~120ms) outside the frame-time measurement window
pointer_move "$SPX" "$SPY"
sleep 0.1
pointer_click
sleep 0.7
pointer_move 640 600
sleep 0.1
pointer_click
sleep 0.12
shot 06c-mid-collapse || exit 1
sleep 0.65

# 5d. Interactive pill customization (Edit Mode toggle, reorder, add quick icon, exit cleanly, verify customized pill)
set_pref "set_boolean('show-system-stats', false)" || true
sleep 0.5
EDIT_PILL_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-clock')")"
if [[ -n "${EDIT_PILL_POS:-}" ]]; then
    read -r SPX SPY <<<"$EDIT_PILL_POS"
fi
pointer_move "$SPX" "$SPY"
sleep 0.1
pointer_click
sleep 0.7

EDIT_BTN_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-edit-btn')")"
echo "[scenario] Edit Mode pencil button center: ${EDIT_BTN_POS:-not-found}"
if [[ -z "${EDIT_BTN_POS:-}" ]]; then
    echo "[scenario] ERROR: Edit Mode pencil button (.nomon-island-edit-btn) not found in expanded header." >&2
    exit 1
fi

read -r EX EY <<<"$EDIT_BTN_POS"
metrics_start "edit-mode-enter" || exit 1
pointer_move "$EX" "$EY"
sleep 0.2
pointer_click
sleep 0.6
metrics_stop || exit 1

EDITOR_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-editor')")"
echo "[scenario] Pill editor view center: ${EDITOR_POS:-not-found}"
if [[ -z "${EDITOR_POS:-}" ]]; then
    echo "[scenario] ERROR: Pill editor view (.nomon-island-editor) not rendered in Edit Mode." >&2
    exit 1
fi
shot 06d-edit-mode || exit 1

# Test reordering the selected first item via the Move Right nudge button
MOVE_RIGHT_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-editor-nudge-btn') && (a.accessible_name === 'Move selected item right' || a.get_accessible_name?.() === 'Move selected item right')")"
echo "[scenario] Move right button center: ${MOVE_RIGHT_POS:-not-found}"
if [[ -z "${MOVE_RIGHT_POS:-}" ]]; then
    echo "[scenario] ERROR: Move right reorder button (.nomon-island-editor-nudge-btn) not found in Edit Mode." >&2
    exit 1
fi

read -r MRX MRY <<<"$MOVE_RIGHT_POS"
pointer_move "$MRX" "$MRY"
sleep 0.2
pointer_click
sleep 0.4

REORDERED_LABEL="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-editor-selected-label') && (a.text ?? a.get_text?.() ?? '').includes('(2 of ')")"
echo "[scenario] Reordered selected label center: ${REORDERED_LABEL:-not-found}"
if [[ -z "${REORDERED_LABEL:-}" ]]; then
    echo "[scenario] ERROR: Expected selected item to move to position 2 after clicking Move Right." >&2
    exit 1
fi

# Add a universally functional quick icon from the picker (Do Not Disturb, with Quick Settings fallback)
PICKER_ITEM_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-editor-picker-item') && (a.accessible_name === 'Add Do Not Disturb to compact pill' || a.get_accessible_name?.() === 'Add Do Not Disturb to compact pill')")"
if [[ -z "${PICKER_ITEM_POS:-}" ]]; then
    PICKER_ITEM_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-editor-picker-item') && (a.accessible_name === 'Add Quick Settings to compact pill' || a.get_accessible_name?.() === 'Add Quick Settings to compact pill')")"
fi
if [[ -z "${PICKER_ITEM_POS:-}" ]]; then
    PICKER_ITEM_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-editor-picker-item')")"
fi
echo "[scenario] Picker item center: ${PICKER_ITEM_POS:-not-found}"
if [[ -z "${PICKER_ITEM_POS:-}" ]]; then
    echo "[scenario] ERROR: No available picker item (.nomon-island-editor-picker-item) found in Edit Mode." >&2
    exit 1
fi

read -r PKX PKY <<<"$PICKER_ITEM_POS"
pointer_move "$PKX" "$PKY"
sleep 0.2
pointer_click
sleep 0.4

# Exit Edit Mode and collapse to customized compact pill via outside click
pointer_move 640 600
sleep 0.1
metrics_start "edit-mode-exit" || exit 1
pointer_click
sleep 0.8
metrics_stop || exit 1

EDITOR_AFTER_EXIT="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-editor')")"
if [[ -n "${EDITOR_AFTER_EXIT:-}" ]]; then
    echo "[scenario] ERROR: Edit Mode failed to exit on outside click." >&2
    exit 1
fi

CUSTOM_QUICK_BTN="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-pill-quick-btn')")"
echo "[scenario] Customized compact pill quick button center: ${CUSTOM_QUICK_BTN:-not-found}"
if [[ -z "${CUSTOM_QUICK_BTN:-}" ]]; then
    echo "[scenario] ERROR: Customized compact pill quick icon button (.nomon-island-pill-quick-btn) not visible." >&2
    exit 1
fi
shot 06e-customized-pill || exit 1

# Restore default pill layout before micro-capsule and fullscreen checks
set_pref "reset('pill-items')" || true
sleep 0.5

# 5e. Micro-capsule resting mode verification (resting micro-capsule -> hover reveal to compact pill -> restore false)
pointer_move 640 600
sleep 0.2
metrics_start "micro-capsule-enter" || exit 1
set_pref "set_boolean('micro-pill-mode', true)" || exit 1
sleep 0.7
metrics_stop || exit 1

MICRO_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-micro-capsule')")"
echo "[scenario] Micro-capsule resting center: ${MICRO_POS:-not-found}"
if [[ -z "${MICRO_POS:-}" ]]; then
    echo "[scenario] ERROR: Micro-capsule (.nomon-island-micro-capsule) not visible when micro-pill-mode is enabled." >&2
    exit 1
fi
shot 06f-micro-capsule || true

read -r MX MY <<<"$MICRO_POS"
metrics_start "micro-capsule-hover-reveal" || exit 1
pointer_move "$MX" "$MY"
sleep 0.6
metrics_stop || exit 1
MICRO_REVEALED_INFO="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-info')")"
echo "[scenario] Compact pill revealed on micro-capsule hover: ${MICRO_REVEALED_INFO:-not-found}"
if [[ -z "${MICRO_REVEALED_INFO:-}" ]]; then
    echo "[scenario] ERROR: Hovering micro-capsule failed to reveal compact pill (.nomon-island-info)." >&2
    exit 1
fi
metrics_start "micro-capsule-exit" || exit 1
pointer_move 640 600
sleep 0.6
set_pref "set_boolean('micro-pill-mode', false)" || exit 1
sleep 0.5
metrics_stop || exit 1

# 6. Fullscreen: island tucks away, hovering at top edge (y = 0) or pushing drops it in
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

# 6a. Pure top-edge hover reveal (gentle pointer arrival at y = 0 without pointer_push_up)
pointer_move 640 300
sleep 0.3
metrics_start "fullscreen-edge-reveal" || exit 1
pointer_move 640 0
sleep 0.7
metrics_stop || exit 1
FS_HOVER_PILL_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-pill')")"
echo "[scenario] Fullscreen pure-hover revealed pill center: ${FS_HOVER_PILL_POS:-not-found}"
if [[ -z "${FS_HOVER_PILL_POS:-}" ]]; then
    echo "[scenario] ERROR: Fullscreen pure top-edge hover (without push) failed to reveal compact pill." >&2
    exit 1
fi
FS_HOVER_EXPANDED="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-workspace-row')")"
if [[ -n "${FS_HOVER_EXPANDED:-}" ]]; then
    echo "[scenario] ERROR: Fullscreen top-edge hover auto-expanded instead of showing compact pill only." >&2
    exit 1
fi
shot 09-fullscreen-edge-reveal || exit 1

# 6b. Off-dead-center upward bump reveal (x = 380 on 1280px must trigger without a dead-center bullseye)
pointer_move 640 400
sleep 2.2
pointer_move 380 300
sleep 0.2
pointer_move 380 0
pointer_push_up
sleep 0.4
FS_BUMP_PILL_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-pill')")"
echo "[scenario] Fullscreen off-dead-center bump (x=380) pill center: ${FS_BUMP_PILL_POS:-not-found}"
if [[ -z "${FS_BUMP_PILL_POS:-}" ]]; then
    echo "[scenario] ERROR: Fullscreen off-dead-center top-edge bump (x=380) failed to reveal compact pill." >&2
    exit 1
fi
FS_BUMP_EXPANDED="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-workspace-row')")"
if [[ -n "${FS_BUMP_EXPANDED:-}" ]]; then
    echo "[scenario] ERROR: Fullscreen top-edge bump auto-expanded instead of showing compact pill only." >&2
    exit 1
fi

# 6b-slide. Horizontal slide from off-center trigger point (x = 380, y = 0) to pill center must NOT flicker/hide
pointer_move 500 2
sleep 0.3
pointer_move 640 16
sleep 0.9
FS_SLIDE_PILL_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-pill')")"
echo "[scenario] Fullscreen horizontal slide to pill center: ${FS_SLIDE_PILL_POS:-not-found}"
if [[ -z "${FS_SLIDE_PILL_POS:-}" ]]; then
    echo "[scenario] ERROR: Fullscreen revealed pill vanished while sliding horizontally from trigger point to pill." >&2
    exit 1
fi

# 6c. Off-center top-edge safety check (near browser tabs / left controls at x = 180 must NOT reveal)
pointer_move 640 400
sleep 2.2
pointer_move 180 300
sleep 0.2
pointer_move 180 0
pointer_push_up
sleep 0.4
FS_OFFCENTER_PILL_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-pill')")"
echo "[scenario] Fullscreen off-center (x=180) pill center (expected empty): ${FS_OFFCENTER_PILL_POS:-none}"
if [[ -n "${FS_OFFCENTER_PILL_POS:-}" ]]; then
    echo "[scenario] ERROR: Fullscreen off-center top-edge push (x=180) unexpectedly revealed the pill." >&2
    exit 1
fi

# 6d. Fullscreen reveal stability with micro-pill-mode = true (must reveal full compact pill, not micro-capsule)
set_pref "set_boolean('micro-pill-mode', true)" || exit 1
sleep 0.4
pointer_move 640 300
sleep 0.2
pointer_move 640 0
sleep 0.7
FS_MICRO_INFO_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-info')")"
echo "[scenario] Fullscreen reveal with micro-pill-mode=true compact info center: ${FS_MICRO_INFO_POS:-not-found}"
if [[ -z "${FS_MICRO_INFO_POS:-}" ]]; then
    echo "[scenario] ERROR: Fullscreen reveal with micro-pill-mode=true failed to show full compact pill." >&2
    exit 1
fi
pointer_move 640 400
sleep 1.2
set_pref "set_boolean('micro-pill-mode', false)" || exit 1
sleep 0.3

# 6e. Fullscreen always-visible stability with hide-in-fullscreen = false
set_pref "set_boolean('hide-in-fullscreen', false)" || exit 1
sleep 0.7
FS_ALWAYS_VISIBLE_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-island-pill')")"
echo "[scenario] Fullscreen always-visible (hide-in-fullscreen=false) pill center: ${FS_ALWAYS_VISIBLE_POS:-not-found}"
if [[ -z "${FS_ALWAYS_VISIBLE_POS:-}" ]]; then
    echo "[scenario] ERROR: Island not visible in fullscreen when hide-in-fullscreen=false." >&2
    exit 1
fi
set_pref "set_boolean('hide-in-fullscreen', true)" || exit 1
sleep 0.4

metrics_write_report || exit 1

gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
