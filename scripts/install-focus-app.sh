#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"

ROOT_DIR="$(nomon_repo_root "${BASH_SOURCE[0]}")"
MODE="${1:---install}"
BIN_DIR="${NOMON_BIN_DIR:-${HOME}/.local/bin}"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
WRAPPER_PATH="$BIN_DIR/nomon-focus"
DESKTOP_PATH="$APP_DIR/local.nomon.Focus.desktop"

case "$MODE" in
    --install)
        mkdir -p -- "$BIN_DIR" "$APP_DIR"
        FOCUS_ENTRY_ESCAPED="$(printf '%q' "$ROOT_DIR/tools/focus.js")"
        printf '#!/usr/bin/env bash\nexec gjs -m %s "$@"\n' "$FOCUS_ENTRY_ESCAPED" > "$WRAPPER_PATH"
        chmod +x -- "$WRAPPER_PATH"

        awk -v rep="$WRAPPER_PATH" '{
            while ((i = index($0, "@EXEC@")) > 0) {
                $0 = substr($0, 1, i - 1) rep substr($0, i + 6)
            }
            print
        }' "$ROOT_DIR/assets/local.nomon.Focus.desktop.in" > "$DESKTOP_PATH"
        if nomon_has_cmd update-desktop-database; then
            update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
        fi
        echo "Installed wrapper: $WRAPPER_PATH"
        echo "Installed desktop entry: $DESKTOP_PATH"
        ;;
    --uninstall)
        rm -f -- "$WRAPPER_PATH" "$DESKTOP_PATH"
        if nomon_has_cmd update-desktop-database; then
            update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
        fi
        echo "Uninstalled Nomon Focus launcher and desktop entry."
        ;;
    *)
        echo "Usage: $0 [--install|--uninstall]" >&2
        exit 1
        ;;
esac
