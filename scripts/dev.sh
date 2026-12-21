#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-}"

# Ensure latest build is installed before launching the nested session
"$ROOT_DIR/scripts/build.sh" --install ${TARGET:+"$TARGET"}

# Collect UUIDs to auto-enable inside the nested GNOME Shell session
UUIDS=()
collect_uuid() {
    local meta="$1/metadata.json"
    if [[ -f "$meta" ]]; then
        local uuid
        uuid="$(sed -nE 's/.*"uuid"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$meta" | head -n 1)"
        [[ -n "$uuid" ]] && UUIDS+=("$uuid")
    fi
}

if [[ -n "$TARGET" ]]; then
    collect_uuid "$ROOT_DIR/extensions/$TARGET"
else
    for dir in "$ROOT_DIR/extensions"/*; do
        [[ -d "$dir" ]] && collect_uuid "$dir"
    done
fi

find_mutter_devkit() {
    if command -v mutter-devkit >/dev/null 2>&1; then
        command -v mutter-devkit
        return 0
    fi

    local candidate
    for candidate in \
        /usr/libexec/mutter-devkit \
        /usr/lib/mutter-devkit \
        /usr/local/libexec/mutter-devkit \
        /usr/lib/mutter-*/mutter-devkit \
        /usr/lib64/mutter-*/mutter-devkit \
        /usr/lib/*/mutter-*/mutter-devkit; do
        if [[ -x "$candidate" ]]; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done

    return 1
}

if ! MUTTER_DEVKIT="$(find_mutter_devkit)"; then
    echo "Error: mutter-devkit is not installed or could not be found in PATH or standard libexec directories." >&2
    echo "Install your distribution's mutter devkit package (e.g. 'mutter-dev-bin' on Debian/Ubuntu, 'mutter-devel' on Fedora, or 'mutter' on Arch) to run a nested GNOME Shell window," >&2
    echo "or log out and back in to test directly in your main session with 'make ui'." >&2
    exit 1
fi

echo "==> Starting nested GNOME Shell (--devkit --wayland) using $MUTTER_DEVKIT..."
echo "==> Auto-enabling: ${UUIDS[*]:-(none)}"

exec dbus-run-session -- bash -c '
    uuids=("$@")
    (
        for _ in $(seq 1 30); do
            if gdbus introspect --session --dest org.gnome.Shell --object-path /org/gnome/Shell 2>/dev/null \
                | grep -q "interface org\.gnome\.Shell\.Extensions"; then
                for uuid in "${uuids[@]}"; do
                    gnome-extensions enable "$uuid" >/dev/null 2>&1 || true
                    echo "[dev] Enabled $uuid"
                done
                break
            fi
            sleep 0.5
        done
    ) &
    exec gnome-shell --devkit --wayland
' _ "${UUIDS[@]}"
