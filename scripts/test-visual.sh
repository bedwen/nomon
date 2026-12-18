#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SLUG="${1:-}"

if [[ -z "$SLUG" ]]; then
    if [[ -f "$ROOT_DIR/extensions/island/metadata.json" ]]; then
        SLUG="island"
    else
        first_meta="$(find "$ROOT_DIR/extensions" -maxdepth 2 -type f -name 'metadata.json' 2>/dev/null | sort | head -n 1 || true)"
        if [[ -n "$first_meta" ]]; then
            SLUG="$(basename "$(dirname "$first_meta")")"
        fi
    fi
fi

if [[ -z "$SLUG" ]]; then
    echo "Usage: $0 <extension-slug>" >&2
    exit 1
fi

EXT_DIR="$ROOT_DIR/extensions/$SLUG"
if [[ ! -f "$EXT_DIR/metadata.json" ]]; then
    echo "Error: extensions/$SLUG/metadata.json not found." >&2
    exit 1
fi

UUID="$(sed -nE 's/.*"uuid"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$EXT_DIR/metadata.json" | head -n 1)"
if [[ -z "$UUID" ]]; then
    echo "Error: uuid not found in extensions/$SLUG/metadata.json." >&2
    exit 1
fi

OUT_DIR="$ROOT_DIR/dist/test-visual/$SLUG"
LOG_FILE="$OUT_DIR/gnome-shell.log"
STATUS_FILE="$OUT_DIR/scenario-status.env"

# Resolve scenario hook: extension-local hook > scripts/visual-scenarios/<slug>.sh > built-in scenario
CUSTOM_HOOK=false
if [[ -f "$EXT_DIR/test-visual-scenario.sh" ]]; then
    SCENARIO_FILE="$EXT_DIR/test-visual-scenario.sh"
    SCENARIO_MODE="custom"
    CUSTOM_HOOK=true
elif [[ -f "$ROOT_DIR/scripts/visual-scenarios/$SLUG.sh" ]]; then
    SCENARIO_FILE="$ROOT_DIR/scripts/visual-scenarios/$SLUG.sh"
    SCENARIO_MODE="custom"
    CUSTOM_HOOK=true
else
    SCENARIO_FILE="$ROOT_DIR/scripts/visual-scenario.sh"
    if [[ "$SLUG" == "island" ]]; then
        SCENARIO_MODE="island"
    else
        SCENARIO_MODE="generic"
    fi
fi

mkdir -p "$OUT_DIR"
rm -f "$OUT_DIR"/*.png "$LOG_FILE" "$STATUS_FILE"

"$ROOT_DIR/scripts/build.sh" --install "$SLUG"

echo "==> Running isolated headless GNOME Shell visual test for $UUID (mode: $SCENARIO_MODE)..."

# GSETTINGS_BACKEND=memory keeps the user's real dconf settings untouched.
SCENARIO_RC=0
GSETTINGS_BACKEND=memory dbus-run-session -- bash "$SCENARIO_FILE" "$UUID" "$OUT_DIR" "$LOG_FILE" "$SCENARIO_MODE" || SCENARIO_RC=$?

echo "==> Captures:"
shopt -s nullglob
PNG_FILES=("$OUT_DIR"/*.png)
shopt -u nullglob
if [[ "${#PNG_FILES[@]}" -gt 0 ]]; then
    ls -lh "${PNG_FILES[@]}"
else
    echo "(no screenshots captured)"
fi

FAILED=0

if [[ "$SCENARIO_RC" -ne 0 ]]; then
    echo "[ERROR] Visual scenario exited with non-zero status: $SCENARIO_RC"
    FAILED=1
fi

echo "==> Extension enablement check:"
if [[ -f "$STATUS_FILE" ]]; then
    # shellcheck disable=SC1090
    source "$STATUS_FILE"
    if [[ "${EXTENSION_ENABLED:-false}" == "true" ]]; then
        echo "EXTENSION_ENABLED=true (state: ${EXTENSION_STATE:-ACTIVE})"
    else
        echo "[ERROR] Target extension $UUID did not reach enabled/active state (state: ${EXTENSION_STATE:-unknown})"
        FAILED=1
    fi
elif [[ "$CUSTOM_HOOK" == "true" ]]; then
    echo "[WARN] Custom scenario hook did not write $STATUS_FILE; skipping status-file enablement check."
else
    echo "[ERROR] Missing scenario status file: $STATUS_FILE"
    FAILED=1
fi

echo "==> Screenshot verification:"
NON_EMPTY_PNGS=0
for png in "${PNG_FILES[@]}"; do
    if [[ -s "$png" ]]; then
        NON_EMPTY_PNGS=$((NON_EMPTY_PNGS + 1))
    else
        echo "[ERROR] Empty screenshot file: $(basename "$png")"
        FAILED=1
    fi
done

if [[ "$NON_EMPTY_PNGS" -eq 0 ]]; then
    echo "[ERROR] No non-empty screenshots were produced in $OUT_DIR"
    FAILED=1
fi

if [[ "$SCENARIO_MODE" == "island" ]]; then
    for required_shot in 01-idle.png 06-hover-expanded.png 07-quicksettings-click.png; do
        if [[ ! -s "$OUT_DIR/$required_shot" ]]; then
            echo "[ERROR] Expected island screenshot missing or empty: $required_shot"
            FAILED=1
        fi
    done
elif [[ "$SCENARIO_MODE" == "generic" ]]; then
    if [[ ! -s "$OUT_DIR/01-idle.png" ]]; then
        echo "[ERROR] Expected generic screenshot missing or empty: 01-idle.png"
        FAILED=1
    fi
fi

echo "==> Error check:"
if [[ ! -f "$LOG_FILE" ]]; then
    echo "[ERROR] Missing GNOME Shell log file: $LOG_FILE"
    FAILED=1
elif grep -iE "$SLUG|nomon|JS ERROR|Exception|TypeError|ReferenceError|SyntaxError" "$LOG_FILE"; then
    echo "==> Errors found in $LOG_FILE"
    FAILED=1
else
    echo "ZERO_ERRORS"
fi

if [[ "$FAILED" -ne 0 ]]; then
    echo "==> Visual test FAILED for $UUID"
    exit 1
fi

echo "==> Visual test PASSED for $UUID ($NON_EMPTY_PNGS screenshot(s) verified)"
