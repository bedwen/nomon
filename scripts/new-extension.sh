#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SLUG="${1:-}"
TITLE="${2:-}"

if [[ -z "$SLUG" ]]; then
    echo "Usage: $0 <slug> [\"Display Name\"]" >&2
    exit 1
fi

if ! LC_ALL=C bash -c '[[ "$1" =~ ^[a-z][a-z0-9-]*$ ]]' _ "$SLUG"; then
    echo "Error: slug must start with a lowercase ASCII letter and contain only lowercase letters, digits, and hyphens (-). Example: quick-notes" >&2
    exit 1
fi

if [[ -z "$TITLE" ]]; then
    TITLE="$SLUG"
fi

EXT_DIR="$ROOT_DIR/extensions/$SLUG"
if [[ -d "$EXT_DIR" ]]; then
    echo "Error: extensions/$SLUG already exists." >&2
    exit 1
fi

SHELL_MAJOR="$(gnome-shell --version 2>/dev/null | sed -nE 's/.* ([0-9]+)\..*/\1/p' | head -n 1 || true)"
SHELL_MAJOR="${SHELL_MAJOR:-50}"

UUID="${SLUG}@nomon.local"
SCHEMA_ID="org.gnome.shell.extensions.nomon-${SLUG}"
SCHEMA_PATH="/org/gnome/shell/extensions/nomon-${SLUG}/"

mkdir -p "$EXT_DIR/schemas"

cat > "$EXT_DIR/metadata.json" <<EOF
{
  "uuid": "${UUID}",
  "name": "${TITLE}",
  "description": "Lightweight, conflict-free GNOME Shell extension built with Nomon.",
  "shell-version": ["${SHELL_MAJOR}"],
  "settings-schema": "${SCHEMA_ID}",
  "version": 1
}
EOF

cat > "$EXT_DIR/schemas/${SCHEMA_ID}.gschema.xml" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<schemalist>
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

export default class ${SLUG//-/}Extension extends Extension {
    enable() {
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
            const indicator = new PanelMenu.Button(0.0, this.metadata.name, false);
            const label = new St.Label({
                text: this.metadata.name,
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
    }
}
EOF

cat > "$EXT_DIR/prefs.js" <<EOF
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class Preferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'preferences-system-symbolic',
        });
        window.add(page);

        const group = new Adw.PreferencesGroup({
            title: 'Appearance',
            description: 'Customize how the extension behaves in the top bar.',
        });
        page.add(group);

        const row = new Adw.SwitchRow({
            title: 'Show panel indicator',
            subtitle: 'Display the extension label in the top bar.',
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

echo "Created: extensions/$SLUG ($UUID)"
echo "Next step: make install EXT=$SLUG"
