#!/usr/bin/env bash
# Visual test scenario for Nomon Clip (clip@nomon.local).
# Executed INSIDE an isolated dbus session by scripts/test-visual.sh.
set -uo pipefail

UUID="$1"
OUT_DIR="$2"
LOG_FILE="$3"
MODE="${4:-clip}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

# shellcheck source=../../scripts/visual-scenario.sh
source "$ROOT_DIR/scripts/visual-scenario.sh"

visual_harness_init "$UUID" "$OUT_DIR" "$LOG_FILE" "$MODE" \
    "01-idle.png 02-palette-open.png" "true" || exit 1

shot 01-idle || exit 1

metrics_init "nomon-clip-palette" || exit 1
metrics_start "palette-open" || exit 1
gdbus call --session \
    --dest org.nomon.Clip \
    --object-path /org/nomon/Clip \
    --method org.nomon.Clip.Open >/dev/null || {
    echo "[scenario] ERROR: Failed to call org.nomon.Clip.Open" >&2
    exit 1
}

sleep 0.5
metrics_stop || exit 1

PALETTE_POS="$(actor_center "a.visible && a.mapped && a.has_style_class_name?.('nomon-clip-palette')")"
echo "[scenario] Clipboard palette center: ${PALETTE_POS:-not-found}"
if [[ -z "${PALETTE_POS:-}" ]]; then
    echo "[scenario] ERROR: Palette (.nomon-clip-palette) did not appear." >&2
    exit 1
fi

shot 02-palette-open || exit 1

metrics_start "palette-close" || exit 1
gdbus call --session \
    --dest org.nomon.Clip \
    --object-path /org/nomon/Clip \
    --method org.nomon.Clip.Close >/dev/null || true

sleep 0.4
metrics_stop || exit 1
metrics_write_report || exit 1
gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
