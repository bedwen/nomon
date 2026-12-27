#!/usr/bin/env bash
# Visual test scenario for Nomon Touchpad (touchpad@nomon.local).
# Executed INSIDE an isolated dbus session by scripts/test-visual.sh.
set -uo pipefail

UUID="$1"
OUT_DIR="$2"
LOG_FILE="$3"
MODE="${4:-touchpad}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

# shellcheck source=../../scripts/visual-scenario.sh
source "$ROOT_DIR/scripts/visual-scenario.sh"

visual_harness_init "$UUID" "$OUT_DIR" "$LOG_FILE" "$MODE" \
    "01-idle.png 02-hud-open.png 03-hud-feedback.png 04-hud-closed.png" "true" || exit 1

set_pref "set_string('input-mode', 'gesture')" || exit 1
set_pref "set_string('activation-mode', 'toggle')" || exit 1
set_pref "set_boolean('show-hud', true)" || exit 1
sleep 0.2

shot 01-idle || exit 1

metrics_init "nomon-touchpad-hud" || exit 1
metrics_start "hud-open" || exit 1
shell_eval_checked "touchpad_hud_open" "
    (() => {
        const ext = Main.extensionManager.lookup('$UUID')?.stateObj;
        if (!ext || !ext._keybinding?._onTrigger)
            throw new Error('Touchpad extension trigger unavailable');
        ext._keybinding._onTrigger({keyCode: 0, keyval: 0, mask: 0, time: 0});
        return 'opened';
    })();" >/dev/null || exit 1

sleep 0.5
metrics_stop || exit 1

HUD_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-touchpad-hud')")"
echo "[scenario] Touchpad HUD center: ${HUD_POS:-not-found}"
if [[ -z "${HUD_POS:-}" ]]; then
    echo "[scenario] ERROR: Touchpad HUD (.nomon-touchpad-hud) did not appear." >&2
    exit 1
fi

shot 02-hud-open || exit 1

shell_eval_checked "touchpad_hud_feedback" "
    (() => {
        const ext = Main.extensionManager.lookup('$UUID')?.stateObj;
        ext._hud.updateSnapshot(ext._gesture.getSnapshot(), {
            label: 'Volume',
            valueText: '65%',
            iconName: 'audio-volume-medium-symbolic',
            level: 0.65,
        });
        return 'feedback-shown';
    })();" >/dev/null || exit 1
sleep 0.2

shot 03-hud-feedback || exit 1

metrics_start "hud-close" || exit 1
shell_eval_checked "touchpad_hud_close" "
    (() => {
        const ext = Main.extensionManager.lookup('$UUID')?.stateObj;
        ext._modal?._onEscape?.();
        return 'closed';
    })();" >/dev/null || exit 1

sleep 0.4
metrics_stop || exit 1

assert_actor_hidden "a.has_style_class_name?.('nomon-touchpad-hud')" "touchpad HUD after close" || exit 1
shot 04-hud-closed || exit 1

metrics_write_report || exit 1
gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
