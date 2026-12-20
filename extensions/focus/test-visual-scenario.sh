#!/usr/bin/env bash
# Visual test scenario for Nomon Focus (focus@nomon.local).
# Executed INSIDE an isolated dbus session by scripts/test-visual.sh.
set -uo pipefail

UUID="$1"
OUT_DIR="$2"
LOG_FILE="$3"
MODE="${4:-focus}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

# shellcheck source=../../scripts/visual-scenario.sh
source "$ROOT_DIR/scripts/visual-scenario.sh"

visual_harness_init "$UUID" "$OUT_DIR" "$LOG_FILE" "$MODE" \
    "01-idle.png 02-focus-running.png" "true" || exit 1

shot 01-idle || exit 1

metrics_init "nomon-focus-capsule" || exit 1
metrics_start "capsule-show" || exit 1
gdbus call --session \
    --dest org.nomon.Focus \
    --object-path /org/nomon/Focus \
    --method org.nomon.Focus.Start "'Deep Work'" >/dev/null || {
    echo "[scenario] ERROR: Failed to call org.nomon.Focus.Start" >&2
    exit 1
}

sleep 0.5
metrics_stop || exit 1

CAPSULE_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-focus-capsule')")"
echo "[scenario] Focus capsule center: ${CAPSULE_POS:-not-found}"
if [[ -z "${CAPSULE_POS:-}" ]]; then
    echo "[scenario] ERROR: Capsule (.nomon-focus-capsule) did not appear." >&2
    exit 1
fi

shot 02-focus-running || exit 1

metrics_start "capsule-hide" || exit 1
gdbus call --session \
    --dest org.nomon.Focus \
    --object-path /org/nomon/Focus \
    --method org.nomon.Focus.Stop >/dev/null || true

sleep 0.3
metrics_stop || exit 1
metrics_write_report || exit 1
gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
