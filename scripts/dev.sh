#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"

ROOT_DIR="$(nomon_repo_root "${BASH_SOURCE[0]}")"
if [[ "${1:-}" == "--" ]]; then
    shift
fi
TARGET="${1:-}"

if [[ -n "$TARGET" ]]; then
    nomon_validate_slug "$TARGET" || exit 1
fi

# Isolate XDG directories so local development sessions never mutate ~/.local or dconf
TMP_XDG_ROOT="$(mktemp -d /tmp/nomon-dev-xdg.XXXXXX)"
DEV_XDG_DATA_HOME="$TMP_XDG_ROOT/data"
DEV_XDG_CONFIG_HOME="$TMP_XDG_ROOT/config"
DEV_XDG_CACHE_HOME="$TMP_XDG_ROOT/cache"
DEV_XDG_STATE_HOME="$TMP_XDG_ROOT/state"
DEV_INSTALL_BASE="$DEV_XDG_DATA_HOME/gnome-shell/extensions"
mkdir -p -- "$DEV_XDG_DATA_HOME" "$DEV_XDG_CONFIG_HOME" "$DEV_XDG_CACHE_HOME" "$DEV_XDG_STATE_HOME"

cleanup_dev_xdg() {
    if [[ -n "${TMP_XDG_ROOT:-}" && -d "$TMP_XDG_ROOT" ]]; then
        rm -rf -- "$TMP_XDG_ROOT"
    fi
}
trap cleanup_dev_xdg EXIT INT TERM

# Ensure latest build is installed into the isolated XDG_DATA_HOME before launching
if [[ -n "$TARGET" ]]; then
    NOMON_INSTALL_DIR="" XDG_DATA_HOME="$DEV_XDG_DATA_HOME" "$ROOT_DIR/scripts/build.sh" --install -- "$TARGET"
else
    NOMON_INSTALL_DIR="" XDG_DATA_HOME="$DEV_XDG_DATA_HOME" "$ROOT_DIR/scripts/build.sh" --install
fi

# Collect only UUIDs that were actually installed into the isolated XDG_DATA_HOME
UUIDS=()
collect_installed_uuid() {
    local ext_dir="$1"
    if [[ -f "$ext_dir/metadata.json" ]]; then
        local uuid
        uuid="$(nomon_get_uuid "$ext_dir")"
        if [[ -n "$uuid" && -d "$DEV_INSTALL_BASE/$uuid" ]]; then
            UUIDS+=("$uuid")
        fi
    fi
}

if [[ -n "$TARGET" ]]; then
    collect_installed_uuid "$ROOT_DIR/extensions/$TARGET"
else
    while IFS= read -r slug; do
        [[ -n "$slug" ]] && collect_installed_uuid "$ROOT_DIR/extensions/$slug"
    done < <(nomon_discover_extension_slugs "$ROOT_DIR/extensions" --core-only)
fi

find_mutter_devkit() {
    if command -v -- mutter-devkit >/dev/null 2>&1; then
        command -v -- mutter-devkit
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
    nomon_log_error "mutter-devkit is not installed or could not be found in PATH or standard libexec directories."
    echo "Install your distribution's mutter devkit package (e.g. 'mutter-dev-bin' on Debian/Ubuntu, 'mutter-devel' on Fedora, or 'mutter' on Arch) to run a nested GNOME Shell window," >&2
    echo "or log out and back in to test directly in your main session with 'make ui'." >&2
    exit 1
fi

nomon_log_info "Starting isolated nested GNOME Shell (--devkit --wayland) using $MUTTER_DEVKIT..."
nomon_log_info "Isolated XDG root: $TMP_XDG_ROOT (GSETTINGS_BACKEND=memory)"
nomon_log_info "Auto-enabling: ${UUIDS[*]:-(none)}"

XDG_DATA_HOME="$DEV_XDG_DATA_HOME" \
XDG_CONFIG_HOME="$DEV_XDG_CONFIG_HOME" \
XDG_CACHE_HOME="$DEV_XDG_CACHE_HOME" \
XDG_STATE_HOME="$DEV_XDG_STATE_HOME" \
GSETTINGS_BACKEND=memory \
dbus-run-session -- bash -c '
    set -uo pipefail
    uuids=("$@")
    POLL_PID=0
    GS_PID=0

    cleanup_session() {
        if [[ "$POLL_PID" -gt 0 ]]; then
            kill "$POLL_PID" 2>/dev/null || true
            wait "$POLL_PID" 2>/dev/null || true
        fi
        if [[ "$GS_PID" -gt 0 ]]; then
            kill "$GS_PID" 2>/dev/null || true
            wait "$GS_PID" 2>/dev/null || true
        fi
    }
    trap cleanup_session EXIT INT TERM

    (
        ready=false
        for _ in $(seq 1 30); do
            if gdbus introspect --session --dest org.gnome.Shell --object-path /org/gnome/Shell 2>/dev/null \
                | grep -q "interface org\.gnome\.Shell\.Extensions"; then
                ready=true
                for uuid in "${uuids[@]}"; do
                    if enable_out="$(gnome-extensions enable "$uuid" 2>&1)"; then
                        echo "[dev] Enabled $uuid"
                    else
                        rc=$?
                        echo "[dev] ERROR: Failed to enable $uuid (exit $rc): ${enable_out:-<no output>}" >&2
                    fi
                done
                break
            fi
            sleep 0.5
        done
        if [[ "$ready" != "true" && "${#uuids[@]}" -gt 0 ]]; then
            echo "[dev] ERROR: Timed out waiting for org.gnome.Shell.Extensions before enabling extensions." >&2
        fi
    ) &
    POLL_PID=$!

    gnome-shell --devkit --wayland &
    GS_PID=$!
    wait "$GS_PID"
    rc=$?

    if [[ "$POLL_PID" -gt 0 ]]; then
        kill "$POLL_PID" 2>/dev/null || true
        wait "$POLL_PID" 2>/dev/null || true
        POLL_PID=0
    fi
    GS_PID=0
    exit "$rc"
' _ "${UUIDS[@]}"
