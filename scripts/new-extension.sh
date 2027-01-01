#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=lib/common.sh
source "$SCRIPT_DIR/lib/common.sh"

ROOT_DIR="$(nomon_repo_root "${BASH_SOURCE[0]}")"
if [[ "${1:-}" == "--" ]]; then
    shift
fi
SLUG="${1:-}"
TITLE="${2:-}"
DESCRIPTION="${3:-Lightweight, conflict-free GNOME Shell extension built with Nomon.}"

if [[ -z "$SLUG" ]]; then
    echo "Usage: $0 <slug> [\"Display Name\"] [\"Description\"]" >&2
    exit 1
fi

if ! nomon_validate_slug "$SLUG" --quiet; then
    nomon_log_error "slug must start with a lowercase ASCII letter and contain only lowercase letters, digits, and hyphens (-). Example: quick-notes"
    exit 1
fi

if [[ -z "$TITLE" ]]; then
    TITLE="$SLUG"
fi

EXT_DIR="$ROOT_DIR/extensions/$SLUG"
if [[ -d "$EXT_DIR" ]]; then
    nomon_log_error "extensions/$SLUG already exists."
    exit 1
fi

UUID="${SLUG}@nomon.local"
SCHEMA_ID="org.gnome.shell.extensions.nomon-${SLUG}"
SCHEMA_PATH="/org/gnome/shell/extensions/nomon-${SLUG}/"
GETTEXT_DOMAIN="nomon-${SLUG}"

to_pascal_case() {
    local input="$1"
    local result=""
    local part
    local IFS='-'
    for part in $input; do
        [[ -z "$part" ]] && continue
        result+="${part^}"
    done
    printf '%s\n' "$result"
}

json_escape_bash() {
    local s="$1"
    s="${s//\\/\\\\}"
    s="${s//\"/\\\"}"
    s="${s//$'\n'/\\n}"
    s="${s//$'\r'/\\r}"
    s="${s//$'\t'/\\t}"
    printf '%s' "$s"
}

write_metadata_json() {
    local out_file="$1"
    if command -v jq >/dev/null 2>&1; then
        jq -n \
            --arg uuid "$UUID" \
            --arg name "$TITLE" \
            --arg description "$DESCRIPTION" \
            --arg schema "$SCHEMA_ID" \
            --arg domain "$GETTEXT_DOMAIN" \
            '{
                uuid: $uuid,
                name: $name,
                description: $description,
                url: "https://github.com/bedwen/nomon",
                "shell-version": ["50", "51"],
                "settings-schema": $schema,
                "gettext-domain": $domain,
                version: 1
            }' > "$out_file"
    elif command -v python3 >/dev/null 2>&1; then
        python3 -I -c '
import json, sys
data = {
    "uuid": sys.argv[1],
    "name": sys.argv[2],
    "description": sys.argv[3],
    "url": "https://github.com/bedwen/nomon",
    "shell-version": ["50", "51"],
    "settings-schema": sys.argv[4],
    "gettext-domain": sys.argv[5],
    "version": 1,
}
with open(sys.argv[6], "w", encoding="utf-8") as fh:
    json.dump(data, fh, indent=2, ensure_ascii=False)
    fh.write("\n")
' "$UUID" "$TITLE" "$DESCRIPTION" "$SCHEMA_ID" "$GETTEXT_DOMAIN" "$out_file"
    else
        local esc_uuid esc_title esc_desc esc_schema esc_domain
        esc_uuid="$(json_escape_bash "$UUID")"
        esc_title="$(json_escape_bash "$TITLE")"
        esc_desc="$(json_escape_bash "$DESCRIPTION")"
        esc_schema="$(json_escape_bash "$SCHEMA_ID")"
        esc_domain="$(json_escape_bash "$GETTEXT_DOMAIN")"
        cat > "$out_file" <<EOF
{
  "uuid": "${esc_uuid}",
  "name": "${esc_title}",
  "description": "${esc_desc}",
  "url": "https://github.com/bedwen/nomon",
  "shell-version": ["50", "51"],
  "settings-schema": "${esc_schema}",
  "gettext-domain": "${esc_domain}",
  "version": 1
}
EOF
    fi
}

CLASS_NAME="$(to_pascal_case "$SLUG")Extension"

mkdir -p "$EXT_DIR/schemas"

write_metadata_json "$EXT_DIR/metadata.json"

cat > "$EXT_DIR/schemas/${SCHEMA_ID}.gschema.xml" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<schemalist gettext-domain="${GETTEXT_DOMAIN}">
  <schema id="${SCHEMA_ID}" path="${SCHEMA_PATH}">
    <key name="show-indicator" type="b">
      <default>true</default>
      <summary>Show panel indicator</summary>
      <description>Controls whether the extension indicator is visible in the top bar.</description>
    </key>
  </schema>
</schemalist>
EOF

cat > "$EXT_DIR/stylesheet.css" <<EOF
/* Prefix all CSS classes with .nomon-${SLUG}- to avoid style collisions */
.nomon-${SLUG}-label {
    padding: 0 6px;
}
EOF

cat > "$EXT_DIR/extension.js" <<EOF
import St from 'gi://St';
import Clutter from 'gi://Clutter';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {ResourceTracker} from './lib/shared/lifecycle.js';
import {watchSetting} from './lib/shared/settings.js';

export default class ${CLASS_NAME} extends Extension {
    enable() {
        this.initTranslations();
        this._t = s => this.gettext(s);
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();
        this._indicator = null;

        watchSetting(
            this._tracker,
            this._settings,
            'show-indicator',
            visible => this._syncIndicator(visible),
            {immediate: true}
        );
    }

    _syncIndicator(visible) {
        if (visible && !this._indicator) {
            const labelText = this._t(this.metadata.name);
            const indicator = new PanelMenu.Button(0.0, labelText, false);
            const label = new St.Label({
                text: labelText,
                y_align: Clutter.ActorAlign.CENTER,
                style_class: 'nomon-${SLUG}-label',
            });
            indicator.add_child(label);
            Main.panel.addToStatusArea(this.uuid, indicator);
            this._indicator = indicator;
        } else if (!visible && this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
    }

    disable() {
        this._tracker?.dispose();
        this._tracker = null;

        this._indicator?.destroy();
        this._indicator = null;

        this._settings = null;
        this._t = null;
    }
}
EOF

cat > "$EXT_DIR/prefs.js" <<EOF
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class Preferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this.initTranslations();
        const _ = s => this.gettext(s);
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: _('General'),
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        const group = new Adw.PreferencesGroup({
            title: _('Appearance'),
            description: _('Customize how the extension behaves in the top bar.'),
        });
        page.add(group);

        const row = new Adw.SwitchRow({
            title: _('Show panel indicator'),
            subtitle: _('Display the extension label in the top bar.'),
        });
        group.add(row);

        settings.bind(
            'show-indicator',
            row,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );
    }
}
EOF

cat > "$EXT_DIR/test-visual-scenario.sh" <<EOF
#!/usr/bin/env bash
# Visual smoke scenario for ${UUID}.
# Executed INSIDE an isolated dbus session by scripts/test-visual.sh.
set -uo pipefail

UUID="\$1"
OUT_DIR="\$2"
LOG_FILE="\$3"
MODE="\${4:-${SLUG}}"

SCRIPT_DIR="\$(cd "\$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="\$(cd "\$SCRIPT_DIR/../.." && pwd)"

# shellcheck source=../../scripts/visual-scenario.sh
source "\$ROOT_DIR/scripts/visual-scenario.sh"

visual_harness_init "\$UUID" "\$OUT_DIR" "\$LOG_FILE" "\$MODE" "01-idle.png" "false" || exit 1

shot 01-idle || exit 1

shell_eval_checked "overview_show" "Main.overview.show(); 'overview-open';" >/dev/null || true
sleep 0.9
shot 02-overview || true
shell_eval_checked "overview_hide" "Main.overview.hide(); 'overview-closed';" >/dev/null || true
sleep 0.6

gnome-extensions info "\$UUID" 2>&1 | grep -E "Name:|Enabled:|State:" || true
EOF
chmod +x "$EXT_DIR/test-visual-scenario.sh"

echo "Created: extensions/$SLUG ($UUID)"
echo "Next step: make install EXT=$SLUG"
