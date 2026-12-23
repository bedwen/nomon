#!/usr/bin/env bash
# Visual test scenario for Nomon Shelf (shelf@nomon.local).
# Executed INSIDE an isolated dbus session by scripts/test-visual.sh.
set -uo pipefail

UUID="$1"
OUT_DIR="$2"
LOG_FILE="$3"
MODE="${4:-shelf}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

# shellcheck source=../../scripts/visual-scenario.sh
source "$ROOT_DIR/scripts/visual-scenario.sh"

visual_harness_init "$UUID" "$OUT_DIR" "$LOG_FILE" "$MODE" \
    "01-idle.png" "false" || exit 1

shot 01-idle || exit 1

STATE_OUT="$(gdbus call --session \
    --dest org.nomon.Shelf \
    --object-path /org/nomon/Shelf \
    --method org.nomon.Shelf.GetState 2>&1)" || {
    echo "[scenario] ERROR: Failed to call org.nomon.Shelf.GetState" >&2
    exit 1
}
echo "[scenario] Initial Shelf state: ${STATE_OUT}"

gdbus call --session \
    --dest org.nomon.Shelf \
    --object-path /org/nomon/Shelf \
    --method org.nomon.Shelf.AddText "Visual test snippet" -1 >/dev/null || {
    echo "[scenario] ERROR: Failed to call org.nomon.Shelf.AddText" >&2
    exit 1
}

gdbus call --session \
    --dest org.nomon.Shelf \
    --object-path /org/nomon/Shelf \
    --method org.nomon.Shelf.Clear >/dev/null || {
    echo "[scenario] ERROR: Failed to call org.nomon.Shelf.Clear" >&2
    exit 1
}

gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
