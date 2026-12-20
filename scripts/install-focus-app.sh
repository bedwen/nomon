#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="${1:---install}"
BIN_DIR="${HOME}/.local/bin"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
WRAPPER_PATH="$BIN_DIR/nomon-focus"
DESKTOP_PATH="$APP_DIR/local.nomon.Focus.desktop"

case "$MODE" in
    --install)
        mkdir -p "$BIN_DIR" "$APP_DIR"
        cat > "$WRAPPER_PATH" <<EOF
#!/usr/bin/env bash
exec gjs -m "$ROOT_DIR/tools/focus.js" "\$@"
EOF
        chmod +x "$WRAPPER_PATH"

        sed "s|@EXEC@|$WRAPPER_PATH|g" "$ROOT_DIR/assets/local.nomon.Focus.desktop.in" > "$DESKTOP_PATH"
        if command -v update-desktop-database >/dev/null 2>&1; then
            update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
        fi
        echo "Installed wrapper: $WRAPPER_PATH"
        echo "Installed desktop entry: $DESKTOP_PATH"
        ;;
    --uninstall)
        rm -f "$WRAPPER_PATH" "$DESKTOP_PATH"
        if command -v update-desktop-database >/dev/null 2>&1; then
            update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
        fi
        echo "Uninstalled Nomon Focus launcher and desktop entry."
        ;;
    *)
        echo "Usage: $0 [--install|--uninstall]" >&2
        exit 1
        ;;
esac
