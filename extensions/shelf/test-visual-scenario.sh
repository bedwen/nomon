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

ADD_OUT="$(gdbus call --session \
    --dest org.nomon.Shelf \
    --object-path /org/nomon/Shelf \
    --method org.nomon.Shelf.AddText -- "Visual test snippet" -1 2>&1)" || {
    echo "[scenario] ERROR: Failed to call org.nomon.Shelf.AddText" >&2
    exit 1
}
if ! printf '%s' "$ADD_OUT" | grep -q '"ok":true'; then
    echo "[scenario] ERROR: AddText did not return ok:true: ${ADD_OUT}" >&2
    exit 1
fi

POPULATED_OUT="$(gdbus call --session \
    --dest org.nomon.Shelf \
    --object-path /org/nomon/Shelf \
    --method org.nomon.Shelf.GetState 2>&1)" || {
    echo "[scenario] ERROR: Failed to call org.nomon.Shelf.GetState after AddText" >&2
    exit 1
}
if ! printf '%s' "$POPULATED_OUT" | grep -q 'Visual test snippet'; then
    echo "[scenario] ERROR: GetState missing added snippet: ${POPULATED_OUT}" >&2
    exit 1
fi

gdbus call --session \
    --dest org.nomon.Shelf \
    --object-path /org/nomon/Shelf \
    --method org.nomon.Shelf.Clear >/dev/null || {
    echo "[scenario] ERROR: Failed to call org.nomon.Shelf.Clear" >&2
    exit 1
}

CLEARED_OUT="$(gdbus call --session \
    --dest org.nomon.Shelf \
    --object-path /org/nomon/Shelf \
    --method org.nomon.Shelf.GetState 2>&1)" || {
    echo "[scenario] ERROR: Failed to call org.nomon.Shelf.GetState after Clear" >&2
    exit 1
}
if ! printf '%s' "$CLEARED_OUT" | grep -q '"items":\[\]'; then
    echo "[scenario] ERROR: Clear did not empty shelf items: ${CLEARED_OUT}" >&2
    exit 1
fi

gnome-extensions info "$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
