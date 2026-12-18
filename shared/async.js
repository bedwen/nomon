/**
 * shared/async.js
 *
 * Non-blocking asynchronous I/O and subprocess helpers for GNOME Shell.
 * Uses only built-in GLib and Gio APIs.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');
Gio._promisify(
    Gio.File.prototype,
    'replace_contents_bytes_async',
    'replace_contents_finish'
);
Gio._promisify(
    Gio.Subprocess.prototype,
    'communicate_utf8_async',
    'communicate_utf8_finish'
);

Gio._promisify(Gio.File.prototype, 'enumerate_children_async', 'enumerate_children_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async', 'next_files_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async', 'close_finish');

const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

/**
 * Lists the entry names of a directory asynchronously.
 */
export async function listDirectory(path, cancellable = null) {
    const dir = Gio.File.new_for_path(path);
    const enumerator = await dir.enumerate_children_async(
        'standard::name',
        Gio.FileQueryInfoFlags.NONE,
        GLib.PRIORITY_DEFAULT,
        cancellable
    );

    const names = [];
    try {
        for (;;) {
            const infos = await enumerator.next_files_async(64, GLib.PRIORITY_DEFAULT, cancellable);
            if (infos.length === 0)
                break;
            for (const info of infos)
                names.push(info.get_name());
        }
    } finally {
        await enumerator.close_async(GLib.PRIORITY_DEFAULT, null).catch(() => {});
    }

    return names;
}

/**
 * Reads a UTF-8 text file asynchronously.
 */
export async function readTextFile(path, cancellable = null) {
    const file = Gio.File.new_for_path(path);
    const [bytes] = await file.load_contents_async(cancellable);
    return textDecoder.decode(bytes);
}

/**
 * Writes a UTF-8 text file atomically and asynchronously.
 */
export async function writeTextFile(path, content, cancellable = null) {
    const file = Gio.File.new_for_path(path);
    const bytes = new GLib.Bytes(textEncoder.encode(content));
    await file.replace_contents_bytes_async(
        bytes,
        null,
        false,
        Gio.FileCreateFlags.REPLACE_DESTINATION,
        cancellable
    );
}

/**
 * Executes an external command asynchronously without blocking the main thread.
 */
export async function execCommand(argv, {cancellable = null, cwd = null} = {}) {
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    });

    if (cwd)
        launcher.set_cwd(cwd);

    const proc = launcher.spawnv(argv);
    const [stdout, stderr] = await proc.communicate_utf8_async(null, cancellable);
    const ok = proc.get_successful();
    const exitStatus = proc.get_exit_status();

    return {
        ok,
        exitStatus,
        stdout: stdout ?? '',
        stderr: stderr ?? '',
    };
}
