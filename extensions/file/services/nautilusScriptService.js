/**
 * extensions/file/services/nautilusScriptService.js
 *
 * Asynchronous installer/remover for the optional file manager helper script
 * at `~/.local/share/nautilus/scripts/Nomon File`. Passes selected URIs safely
 * to `org.nomon.File.OpenForUris` over the session D-Bus. Zero sync I/O.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ensureDirectoryAsync} from '../lib/shared/async.js';
import {joinPath} from '../logic/outputNaming.js';

Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');
Gio._promisify(Gio.File.prototype, 'delete_async', 'delete_finish');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'set_attributes_async', 'set_attributes_finish');

const SCRIPT_NAME = 'Nomon File';
const OWNER_ONLY_EXEC_MODE = 0o700;
const textEncoder = new TextEncoder();

/**
 * Sets owner-only rwx (0o700) permissions asynchronously on a file or directory.
 *
 * @param {Gio.File} file
 * @returns {Promise<void>}
 */
async function setOwnerOnlyExecModeAsync(file) {
    const info = new Gio.FileInfo();
    info.set_attribute_uint32('unix::mode', OWNER_ONLY_EXEC_MODE);
    await file.set_attributes_async(
        info,
        Gio.FileQueryInfoFlags.NONE,
        GLib.PRIORITY_DEFAULT,
        null
    );
}

const SCRIPT_CONTENT = `#!/usr/bin/env bash
set -euo pipefail

# Build a GVariant string array literal safely from selected file URIs
if [[ -z "\${NAUTILUS_SCRIPT_SELECTED_URIS:-}" ]]; then
    exit 0
fi

if command -v python3 >/dev/null 2>&1; then
    PAYLOAD="$(python3 -c '
import json, os
uris = [u.strip() for u in os.environ.get("NAUTILUS_SCRIPT_SELECTED_URIS", "").splitlines() if u.strip()]
print(json.dumps(uris))
')"
    exec gdbus call --session \\
        --dest org.nomon.File \\
        --object-path /org/nomon/File \\
        --method org.nomon.File.OpenForUris \\
        "$PAYLOAD" >/dev/null 2>&1
fi

exit 0
`;

export function getNautilusScriptPath() {
    const dataDir = GLib.get_user_data_dir();
    return joinPath(dataDir, `nautilus/scripts/${SCRIPT_NAME}`);
}

export class NautilusScriptService {
    /**
     * Checks asynchronously whether the helper script is installed.
     *
     * @returns {Promise<boolean>}
     */
    async isInstalled() {
        try {
            const file = Gio.File.new_for_path(getNautilusScriptPath());
            await file.query_info_async(
                'standard::type',
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                null
            );
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Installs the helper script asynchronously with owner-only (0o700)
     * permissions on both the scripts directory and the script file.
     *
     * @returns {Promise<string>} Installed script path.
     */
    async install() {
        const scriptPath = getNautilusScriptPath();
        const dirPath = GLib.path_get_dirname(scriptPath);
        await ensureDirectoryAsync(dirPath, null, OWNER_ONLY_EXEC_MODE);
        await setOwnerOnlyExecModeAsync(Gio.File.new_for_path(dirPath)).catch(() => {});

        const scriptFile = Gio.File.new_for_path(scriptPath);
        const bytes = new GLib.Bytes(textEncoder.encode(SCRIPT_CONTENT));
        await scriptFile.replace_contents_bytes_async(
            bytes,
            null,
            false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
            null
        );
        await setOwnerOnlyExecModeAsync(scriptFile);
        return scriptPath;
    }

    /**
     * Removes the helper script asynchronously if present.
     *
     * @returns {Promise<void>}
     */
    async uninstall() {
        const file = Gio.File.new_for_path(getNautilusScriptPath());
        try {
            await file.delete_async(GLib.PRIORITY_DEFAULT, null);
        } catch {
            // File already absent
        }
    }

    /**
     * Synchronizes the on-disk helper script with the desired enabled state.
     *
     * @param {boolean} enabled
     * @returns {Promise<boolean>}
     */
    async syncEnabled(enabled) {
        if (enabled) {
            await this.install();
            return true;
        }
        await this.uninstall();
        return false;
    }
}
