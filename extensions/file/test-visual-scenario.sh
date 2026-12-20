#!/usr/bin/env bash
# Visual test scenario for Nomon File (file@nomon.local).
# Executed INSIDE an isolated dbus session by scripts/test-visual.sh.
set -uo pipefail

UUID="$1"
OUT_DIR="$2"
LOG_FILE="$3"
MODE="${4:-file}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

# shellcheck source=../../scripts/visual-scenario.sh
source "$ROOT_DIR/scripts/visual-scenario.sh"

SAMPLE_FILE="$OUT_DIR/sample-image.png"

file_cleanup() {
    rm -f "$SAMPLE_FILE"
}
visual_register_cleanup file_cleanup

visual_harness_init "$UUID" "$OUT_DIR" "$LOG_FILE" "$MODE" \
    "01-idle.png 02-radial-open.png" "true" || exit 1

# 1. Idle state screenshot
shot 01-idle || exit 1

# 2. Create a small sample file to pass over D-Bus
printf 'nomon-file-visual-test\n' > "$SAMPLE_FILE"
SAMPLE_URI="file://$SAMPLE_FILE"

# 3. Position pointer near center and open the radial wheel via org.nomon.File D-Bus
metrics_init "nomon-file-wheel" || exit 1
pointer_move 640 360 || exit 1
sleep 0.2

metrics_start "radial-open" || exit 1
gdbus call --session \
    --dest org.nomon.File \
    --object-path /org/nomon/File \
    --method org.nomon.File.OpenForUris \
    "['$SAMPLE_URI']" >/dev/null || {
    echo "[scenario] ERROR: Failed to call org.nomon.File.OpenForUris" >&2
    exit 1
}

sleep 0.6
metrics_stop || exit 1

WHEEL_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-file-wheel')")"
echo "[scenario] Radial wheel center: ${WHEEL_POS:-not-found}"
if [[ -z "${WHEEL_POS:-}" ]]; then
    echo "[scenario] ERROR: Radial wheel (.nomon-file-wheel) did not appear." >&2
    exit 1
fi

shot 02-radial-open || exit 1

# 4. Hover over top-right slice and verify close over D-Bus
pointer_move 685 280 || true
sleep 0.3

metrics_start "radial-close" || exit 1
gdbus call --session \
    --dest org.nomon.File \
    --object-path /org/nomon/File \
    --method org.nomon.File.Close >/dev/null || true

sleep 0.4
metrics_stop || exit 1
metrics_write_report || exit 1
gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
