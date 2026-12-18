#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SLUG="${1:-island}"
EXT_DIR="$ROOT_DIR/extensions/$SLUG"

if [[ ! -f "$EXT_DIR/metadata.json" ]]; then
    echo "Error: extensions/$SLUG/metadata.json not found." >&2
    exit 1
fi

UUID="$(sed -nE 's/.*"uuid"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$EXT_DIR/metadata.json" | head -n 1)"
OUT_DIR="$ROOT_DIR/dist/test-visual/$SLUG"
LOG_FILE="$OUT_DIR/gnome-shell.log"
SCENARIO_FILE="$ROOT_DIR/scripts/visual-scenario.sh"

mkdir -p "$OUT_DIR"
rm -f "$OUT_DIR"/*.png "$LOG_FILE"

"$ROOT_DIR/scripts/build.sh" --install "$SLUG"

echo "==> Running isolated headless GNOME Shell 50 visual test for $UUID..."

# GSETTINGS_BACKEND=memory keeps the user's real dconf settings untouched.
GSETTINGS_BACKEND=memory dbus-run-session -- bash "$SCENARIO_FILE" "$UUID" "$OUT_DIR" "$LOG_FILE"

echo "==> Captures:"
ls -lh "$OUT_DIR"/*.png 2>/dev/null || echo "(no screenshots captured)"

echo "==> Error check:"
if grep -iE "$SLUG|nomon|JS ERROR|Exception|TypeError|ReferenceError|SyntaxError" "$LOG_FILE"; then
    echo "==> Errors found in $LOG_FILE"
    exit 1
else
    echo "ZERO_ERRORS"
fi
