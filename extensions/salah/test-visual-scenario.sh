#!/usr/bin/env bash
# Visual test scenario for Nomon Salah (salah@nomon.local).
# Executed INSIDE an isolated dbus session by scripts/test-visual.sh.
set -uo pipefail

UUID="$1"
OUT_DIR="$2"
LOG_FILE="$3"
MODE="${4:-salah}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

# shellcheck source=../../scripts/visual-scenario.sh
source "$ROOT_DIR/scripts/visual-scenario.sh"

visual_harness_init "$UUID" "$OUT_DIR" "$LOG_FILE" "$MODE" \
    "01-idle.png 02-configured.png" "false" || exit 1

shot 01-idle || exit 1

IDLE_STATE="$(gdbus call --session \
    --dest org.nomon.Salah \
    --object-path /org/nomon/Salah \
    --method org.nomon.Salah.GetState 2>&1)" || {
    echo "[scenario] ERROR: Failed to call org.nomon.Salah.GetState: $IDLE_STATE" >&2
    exit 1
}
echo "[scenario] Salah idle state: $IDLE_STATE"
if [[ "$IDLE_STATE" != *'"available":true'* || "$IDLE_STATE" != *'"configured":false'* ]]; then
    echo "[scenario] ERROR: Unexpected initial Salah state (expected available=true, configured=false)." >&2
    exit 1
fi

set_pref "set_double('latitude', 41.0082)" || exit 1
set_pref "set_double('longitude', 28.9784)" || exit 1
set_pref "set_boolean('location-configured', true)" || exit 1
sleep 0.4

CONFIGURED_STATE="$(gdbus call --session \
    --dest org.nomon.Salah \
    --object-path /org/nomon/Salah \
    --method org.nomon.Salah.GetState 2>&1)" || {
    echo "[scenario] ERROR: Failed to call org.nomon.Salah.GetState after configuring location: $CONFIGURED_STATE" >&2
    exit 1
}
echo "[scenario] Salah configured state: $CONFIGURED_STATE"
if [[ "$CONFIGURED_STATE" != *'"configured":true'* || "$CONFIGURED_STATE" == *'"time":"--:--"'* ]]; then
    echo "[scenario] ERROR: Salah did not compute prayer times after configuring coordinates." >&2
    exit 1
fi

shot 02-configured || exit 1

set_pref "set_boolean('location-configured', false)" || true
gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
