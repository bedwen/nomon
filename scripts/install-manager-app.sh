#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"

ROOT_DIR="$(nomon_repo_root "${BASH_SOURCE[0]}")"
if [[ $# -gt 1 ]]; then
    echo "Usage: $0 [--install|--uninstall]" >&2
    exit 1
fi
MODE="${1:---install}"

BIN_DIR="${NOMON_BIN_DIR:-${HOME}/.local/bin}"
[[ "$BIN_DIR" != "/" ]] && BIN_DIR="${BIN_DIR%/}"
XDG_DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
[[ "$XDG_DATA_DIR" != "/" ]] && XDG_DATA_DIR="${XDG_DATA_DIR%/}"
APP_DIR="${XDG_DATA_DIR}/applications"
ICON_DIR="${XDG_DATA_DIR}/icons/hicolor/scalable/apps"
LOCALE_DIR="${NOMON_LOCALE_DIR:-${XDG_DATA_DIR}/locale}"
[[ "$LOCALE_DIR" != "/" ]] && LOCALE_DIR="${LOCALE_DIR%/}"

WRAPPER_PATH="$BIN_DIR/nomon-manager"
DESKTOP_PATH="$APP_DIR/local.nomon.Manager.desktop"
ICON_SRC="$ROOT_DIR/assets/icons/hicolor/scalable/apps/local.nomon.Manager.svg"
ICON_PATH="$ICON_DIR/local.nomon.Manager.svg"
MANAGER_ENTRY="$ROOT_DIR/tools/manager.js"
DESKTOP_TEMPLATE="$ROOT_DIR/assets/local.nomon.Manager.desktop.in"
MANAGER_PO_DIR="$ROOT_DIR/tools/manager/po"
MANAGER_DOMAIN="nomon-manager"

install_manager_translations() {
    if [[ ! -d "$MANAGER_PO_DIR" ]] || ! compgen -G "$MANAGER_PO_DIR/*.po" > /dev/null; then
        return 0
    fi
    if ! nomon_has_cmd msgfmt; then
        nomon_log_warn "msgfmt not found; skipping Nomon Manager translation compilation."
        return 0
    fi

    local po_file lang mo_dir
    local LC_ALL=C
    for po_file in "$MANAGER_PO_DIR"/*.po; do
        [[ -f "$po_file" ]] || continue
        lang="$(basename -- "$po_file" .po)"
        if [[ -z "$lang" || "$lang" == *".."* || "$lang" == *"/"* || ! "$lang" =~ ^[A-Za-z0-9_@.-]+$ ]]; then
            nomon_log_error "invalid locale filename in tools/manager/po/: $(basename -- "$po_file")"
            return 1
        fi
        mo_dir="$LOCALE_DIR/$lang/LC_MESSAGES"
        mkdir -p -- "$mo_dir"
        msgfmt --output-file="$mo_dir/${MANAGER_DOMAIN}.mo" -- "$po_file"
        echo "Installed locale catalog: $mo_dir/${MANAGER_DOMAIN}.mo"
    done
}

uninstall_manager_translations() {
    if [[ ! -d "$LOCALE_DIR" ]]; then
        return 0
    fi
    local mo_file
    while IFS= read -r -d '' mo_file; do
        rm -f -- "$mo_file"
        echo "Removed locale catalog: $mo_file"
    done < <(find "$LOCALE_DIR" -path "*/LC_MESSAGES/${MANAGER_DOMAIN}.mo" -type f -print0 2>/dev/null)
}

case "$MODE" in
    --install)
        if [[ ! -f "$MANAGER_ENTRY" ]]; then
            nomon_log_error "Nomon Manager entrypoint not found: $MANAGER_ENTRY"
            exit 1
        fi
        if [[ ! -f "$DESKTOP_TEMPLATE" ]]; then
            nomon_log_error "Nomon Manager desktop template not found: $DESKTOP_TEMPLATE"
            exit 1
        fi

        mkdir -p -- "$BIN_DIR" "$APP_DIR"
        MANAGER_ENTRY_ESCAPED="$(printf '%q' "$MANAGER_ENTRY")"
        printf '#!/usr/bin/env bash\nexec gjs -m %s "$@"\n' "$MANAGER_ENTRY_ESCAPED" > "$WRAPPER_PATH"
        chmod +x -- "$WRAPPER_PATH"

        awk -v rep="$WRAPPER_PATH" '{
            while ((i = index($0, "@EXEC@")) > 0) {
                $0 = substr($0, 1, i - 1) rep substr($0, i + 6)
            }
            print
        }' "$DESKTOP_TEMPLATE" > "$DESKTOP_PATH"

        if [[ -f "$ICON_SRC" ]]; then
            mkdir -p -- "$ICON_DIR"
            cp -- "$ICON_SRC" "$ICON_PATH"
            echo "Installed icon: $ICON_PATH"
        fi

        if nomon_has_cmd update-desktop-database; then
            update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
        fi
        install_manager_translations
        echo "Installed wrapper: $WRAPPER_PATH"
        echo "Installed desktop entry: $DESKTOP_PATH"
        ;;
    --uninstall)
        rm -f -- "$WRAPPER_PATH" "$DESKTOP_PATH" "$ICON_PATH"
        uninstall_manager_translations
        if nomon_has_cmd update-desktop-database; then
            update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
        fi
        echo "Uninstalled Nomon Manager launcher and desktop entry."
        ;;
    *)
        echo "Usage: $0 [--install|--uninstall]" >&2
        exit 1
        ;;
esac
