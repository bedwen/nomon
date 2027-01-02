/**
 * shared/prefsBridge.js
 *
 * Lightweight GTK 4 / Libadwaita preferences bridge that directs users from
 * GNOME Extensions preferences directly to the corresponding embedded settings
 * page inside Nomon Manager (`tools/manager.js --extension <slug>`).
 *
 * Security & lifecycle invariants:
 * - Zero synchronous file/subprocess/D-Bus I/O (uses shared/async.js).
 * - Zero shell string execution (explicit argv array via Gio.Subprocess).
 * - All GTK signals and cancellables tracked via ResourceTracker.
 */

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {dbusCall, isSafeRegularFileAsync} from './async.js';
import {
    DEPENDENCY_STATUS,
    buildDependencyBannerState,
    classifyExtensionDependencyInfo,
} from './extensionDependencyLogic.js';
import {ResourceTracker} from './lifecycle.js';

const NOMON_UUID_SUFFIX = '@nomon.local';
const VALID_SLUG_RE = /^[a-z][a-z0-9-]*$/;
// GNOME Shell owns 'org.gnome.Shell' and exports the 'org.gnome.Shell.Extensions'
// interface at '/org/gnome/Shell' (matching tools/manager/services/shellDbusService.js).
export const SHELL_EXTENSIONS_BUS = 'org.gnome.Shell';
export const SHELL_EXTENSIONS_PATH = '/org/gnome/Shell';
export const SHELL_EXTENSIONS_IFACE = 'org.gnome.Shell.Extensions';
const SHELL_EXTENSIONS_TIMEOUT_MS = 3000;

/**
 * Queries `org.gnome.Shell.Extensions.GetExtensionInfo` asynchronously and
 * returns a classified dependency status without blocking or throwing.
 *
 * @param {string} uuid
 * @param {object} [options]
 * @param {Gio.Cancellable|null} [options.cancellable=null]
 * @param {typeof dbusCall} [options.dbusCallFn=dbusCall]
 * @returns {Promise<'enabled'|'disabled'|'not-installed'|'unavailable'>}
 */
export async function queryExtensionDependencyStatus(uuid, {
    cancellable = null,
    dbusCallFn = dbusCall,
} = {}) {
    if (typeof uuid !== 'string' || !uuid.trim())
        return DEPENDENCY_STATUS.UNAVAILABLE;

    try {
        const reply = await dbusCallFn(
            SHELL_EXTENSIONS_BUS,
            SHELL_EXTENSIONS_PATH,
            SHELL_EXTENSIONS_IFACE,
            'GetExtensionInfo',
            {
                parameters: new GLib.Variant('(s)', [uuid.trim()]),
                replyType: '(a{sv})',
                timeoutMs: SHELL_EXTENSIONS_TIMEOUT_MS,
                cancellable,
            }
        );
        const unpacked = reply?.recursiveUnpack?.() ?? reply?.deepUnpack?.();
        const info = Array.isArray(unpacked) ? unpacked[0] : unpacked;
        return classifyExtensionDependencyInfo(info);
    } catch {
        return DEPENDENCY_STATUS.UNAVAILABLE;
    }
}

/**
 * Requests GNOME Shell to enable an installed extension asynchronously via
 * `org.gnome.Shell.Extensions.EnableExtension`.
 *
 * @param {string} uuid
 * @param {object} [options]
 * @param {Gio.Cancellable|null} [options.cancellable=null]
 * @param {typeof dbusCall} [options.dbusCallFn=dbusCall]
 * @returns {Promise<boolean>}
 */
export async function enableShellExtensionAsync(uuid, {
    cancellable = null,
    dbusCallFn = dbusCall,
} = {}) {
    if (typeof uuid !== 'string' || !uuid.trim())
        return false;

    try {
        const reply = await dbusCallFn(
            SHELL_EXTENSIONS_BUS,
            SHELL_EXTENSIONS_PATH,
            SHELL_EXTENSIONS_IFACE,
            'EnableExtension',
            {
                parameters: new GLib.Variant('(s)', [uuid.trim()]),
                replyType: '(b)',
                timeoutMs: SHELL_EXTENSIONS_TIMEOUT_MS,
                cancellable,
            }
        );
        const unpacked = reply?.deepUnpack?.();
        return Boolean(Array.isArray(unpacked) ? unpacked[0] : unpacked);
    } catch {
        return false;
    }
}

/**
 * Normalizes an extension slug or `<slug>@nomon.local` UUID into a validated
 * lowercase slug, or returns null if invalid.
 *
 * @param {string|null|undefined} target
 * @returns {string|null}
 */
export function normalizeExtensionSlug(target) {
    if (typeof target !== 'string')
        return null;
    const trimmed = target.trim().toLowerCase();
    if (!trimmed)
        return null;
    const slug = trimmed.endsWith(NOMON_UUID_SUFFIX)
        ? trimmed.slice(0, -NOMON_UUID_SUFFIX.length)
        : trimmed;
    return VALID_SLUG_RE.test(slug) ? slug : null;
}

/**
 * Builds candidate filesystem paths for locating `nomon-manager` or
 * `tools/manager.js` without relying on `import.meta.url` or `Gio.File.new_for_uri`.
 *
 * @param {object} [options]
 * @param {string|null} [options.homeDir]
 * @param {string|null} [options.extensionPath]
 * @returns {{binCandidates: string[], scriptCandidates: string[]}}
 */
export function buildManagerCandidatePaths({
    homeDir = null,
    extensionPath = null,
} = {}) {
    const home = typeof homeDir === 'string' && homeDir.trim()
        ? homeDir.trim()
        : (GLib.get_home_dir?.() || '');

    const binCandidates = [];
    const scriptCandidates = [];

    if (home) {
        binCandidates.push(GLib.build_filenamev([home, '.local', 'bin', 'nomon-manager']));
        scriptCandidates.push(
            GLib.build_filenamev([home, 'Documents', 'nomon', 'tools', 'manager.js']),
            GLib.build_filenamev([home, 'Projects', 'nomon', 'tools', 'manager.js']),
            GLib.build_filenamev([home, 'src', 'nomon', 'tools', 'manager.js']),
            GLib.build_filenamev([home, 'nomon', 'tools', 'manager.js']),
            GLib.build_filenamev([home, '.local', 'share', 'nomon', 'tools', 'manager.js'])
        );
    }

    // If running from a repo checkout (`<repo>/extensions/<slug>`), resolve `<repo>/tools/manager.js`.
    if (typeof extensionPath === 'string' && extensionPath.trim()) {
        const extDir = GLib.path_get_dirname(extensionPath.trim());
        const repoCandidate = GLib.path_get_dirname(extDir);
        if (repoCandidate) {
            scriptCandidates.unshift(
                GLib.build_filenamev([repoCandidate, 'tools', 'manager.js'])
            );
        }
    }

    return {
        binCandidates: Array.from(new Set(binCandidates)),
        scriptCandidates: Array.from(new Set(scriptCandidates)),
    };
}

/**
 * Resolves an explicit argv array for launching Nomon Manager directly to the
 * requested extension's embedded settings page, or null if unavailable.
 *
 * @param {string} target
 * @param {object} [options]
 * @param {Gio.Cancellable|null} [options.cancellable]
 * @param {(name: string) => string|null} [options.findProgramInPath]
 * @param {(path: string, maxBytes: number|null, cancellable: Gio.Cancellable|null) => Promise<boolean>} [options.isSafeFileFn]
 * @param {string|null} [options.homeDir]
 * @param {string|null} [options.extensionPath]
 * @returns {Promise<string[]|null>}
 */
export async function resolveManagerLaunchArgv(target, {
    cancellable = null,
    findProgramInPath = name => GLib.find_program_in_path(name),
    isSafeFileFn = isSafeRegularFileAsync,
    homeDir = null,
    extensionPath = null,
} = {}) {
    const slug = normalizeExtensionSlug(target);
    if (!slug)
        return null;

    const pathBinary = findProgramInPath?.('nomon-manager');
    if (pathBinary && typeof pathBinary === 'string')
        return [pathBinary, '--extension', slug];

    const {binCandidates, scriptCandidates} = buildManagerCandidatePaths({
        homeDir,
        extensionPath,
    });

    for (const candidate of binCandidates) {
        try {
            if (await isSafeFileFn(candidate, null, cancellable))
                return [candidate, '--extension', slug];
        } catch {
            // Continue checking remaining candidates
        }
    }

    const gjsBinary = findProgramInPath?.('gjs');
    if (gjsBinary && typeof gjsBinary === 'string') {
        for (const scriptPath of scriptCandidates) {
            try {
                if (await isSafeFileFn(scriptPath, null, cancellable))
                    return [gjsBinary, '-m', scriptPath, '--extension', slug];
            } catch {
                // Continue checking remaining candidates
            }
        }
    }

    return null;
}

/**
 * Launches Nomon Manager asynchronously using an explicit argv array.
 *
 * @param {string} target
 * @param {object} [options]
 * @param {Gio.Cancellable|null} [options.cancellable]
 * @param {string|null} [options.extensionPath]
 * @param {(argv: string[]) => any} [options.spawnFn]
 * @param {typeof resolveManagerLaunchArgv} [options.resolveArgvFn]
 * @returns {Promise<{ok: boolean, argv: string[]|null, reason: string|null}>}
 */
export async function launchNomonManager(target, {
    cancellable = null,
    extensionPath = null,
    spawnFn = argv => Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE),
    resolveArgvFn = resolveManagerLaunchArgv,
    t = s => s,
} = {}) {
    const translate = typeof t === 'function' ? t : (s => s);
    const argv = await resolveArgvFn(target, {cancellable, extensionPath});
    if (!argv) {
        return {
            ok: false,
            argv: null,
            reason: translate('Nomon Manager could not be found. Launch it with "make ui" from the Nomon repository or install nomon-manager in ~/.local/bin.'),
        };
    }

    try {
        spawnFn(argv);
        return {ok: true, argv, reason: null};
    } catch (err) {
        const message = err?.message || String(err);
        return {
            ok: false,
            argv,
            reason: translate('Could not launch Nomon Manager: {error}').replace('{error}', message),
        };
    }
}

/**
 * Creates a live Libadwaita `Adw.Banner` that asynchronously queries GNOME Shell
 * for a required companion extension (e.g. `island@nomon.local` for Nomon Shelf)
 * and offers one-click `EnableExtension` with cancellable lifecycle cleanup.
 *
 * @param {object} options
 * @param {{uuid: string, name?: string, dependentName?: string}} options.dependency
 * @param {ResourceTracker} options.tracker
 * @param {(message: string) => void} [options.onToast=null]
 * @param {typeof queryExtensionDependencyStatus} [options.queryDependencyFn=queryExtensionDependencyStatus]
 * @param {typeof enableShellExtensionAsync} [options.enableExtensionFn=enableShellExtensionAsync]
 * @returns {{banner: Adw.Banner, refresh: () => void}}
 */
export function createExtensionDependencyBanner({
    dependency,
    tracker,
    onToast = null,
    queryDependencyFn = queryExtensionDependencyStatus,
    enableExtensionFn = enableShellExtensionAsync,
    t = s => s,
}) {
    const translate = typeof t === 'function' ? t : (s => s);
    const banner = new Adw.Banner({
        use_markup: false,
        revealed: false,
    });

    const depUuid = dependency.uuid.trim();
    const depName = dependency.name || depUuid;
    const dependentName = dependency.dependentName || 'This extension';
    const depScope = tracker.createScope();
    let enableInFlight = false;

    const applyBanner = (status, enableFailed = false) => {
        if (tracker.disposed)
            return;
        const state = buildDependencyBannerState(status, {
            dependencyName: depName,
            dependentName,
            enableFailed,
        });
        banner.set_title(state.title);
        banner.set_button_label(state.buttonLabel);
        banner.set_revealed(state.revealed);
    };

    const refresh = () => {
        if (tracker.disposed)
            return;
        const cancellable = depScope.createCancellable();
        queryDependencyFn(depUuid, {cancellable})
            .then(status => {
                if (!tracker.disposed && !cancellable.is_cancelled())
                    applyBanner(status, false);
            })
            .catch(() => {
                if (!tracker.disposed)
                    applyBanner(DEPENDENCY_STATUS.UNAVAILABLE, false);
            });
    };

    tracker.connect(banner, 'button-clicked', () => {
        if (enableInFlight || tracker.disposed)
            return;
        enableInFlight = true;
        const cancellable = depScope.createCancellable();
        enableExtensionFn(depUuid, {cancellable})
            .then(enabled => {
                if (tracker.disposed || cancellable.is_cancelled())
                    return;
                if (enabled) {
                    applyBanner(DEPENDENCY_STATUS.ENABLED, false);
                    onToast?.(translate('Enabled {name}').replace('{name}', depName));
                    refresh();
                } else {
                    applyBanner(DEPENDENCY_STATUS.DISABLED, true);
                }
            })
            .catch(() => {
                if (!tracker.disposed)
                    applyBanner(DEPENDENCY_STATUS.DISABLED, true);
            })
            .finally(() => {
                enableInFlight = false;
            });
    });

    refresh();
    return {banner, refresh};
}

/**
 * Populates a GNOME Extensions preferences window with a clean, lightweight
 * Libadwaita bridge pointing to the extension's embedded settings page in
 * Nomon Manager.
 *
 * @param {object} options
 * @param {Adw.PreferencesWindow} options.window
 * @param {string} options.slug
 * @param {string} options.title
 * @param {string} options.description
 * @param {string} [options.iconName='preferences-system-symbolic']
 * @param {string|null} [options.extensionPath=null]
 * @param {{uuid: string, name?: string, dependentName?: string}|null} [options.dependency=null]
 * @param {typeof queryExtensionDependencyStatus} [options.queryDependencyFn=queryExtensionDependencyStatus]
 * @param {typeof enableShellExtensionAsync} [options.enableExtensionFn=enableShellExtensionAsync]
 */
export function fillManagerBridgePreferencesWindow({
    window,
    slug,
    title,
    description,
    iconName = 'preferences-system-symbolic',
    extensionPath = null,
    dependency = null,
    queryDependencyFn = queryExtensionDependencyStatus,
    enableExtensionFn = enableShellExtensionAsync,
    t = s => s,
}) {
    const translate = typeof t === 'function' ? t : (s => s);
    const tracker = new ResourceTracker();
    const safeSlug = normalizeExtensionSlug(slug) || 'island';

    const hasDependency = Boolean(dependency && typeof dependency.uuid === 'string' && dependency.uuid.trim());
    window.set_default_size?.(520, hasDependency ? 520 : 420);
    window.set_title?.(title);

    const page = new Adw.PreferencesPage({
        title,
        icon_name: iconName,
    });

    if (hasDependency) {
        const {banner} = createExtensionDependencyBanner({
            dependency: {
                ...dependency,
                dependentName: dependency.dependentName || title,
            },
            tracker,
            onToast: message => {
                window.add_toast?.(new Adw.Toast({
                    title: message,
                    use_markup: false,
                }));
            },
            queryDependencyFn,
            enableExtensionFn,
            t: translate,
        });
        const bannerGroup = new Adw.PreferencesGroup();
        bannerGroup.add(banner);
        page.add(bannerGroup);
    }

    const contentBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 12,
        halign: Gtk.Align.CENTER,
        valign: Gtk.Align.CENTER,
    });

    const openBtn = new Gtk.Button({
        label: translate('Open in Nomon Manager'),
        halign: Gtk.Align.CENTER,
        css_classes: ['suggested-action', 'pill'],
    });
    openBtn.update_property?.(
        [Gtk.AccessibleProperty.LABEL],
        [translate('Open {title} in Nomon Manager').replace('{title}', title)]
    );
    contentBox.append(openBtn);

    const noticeLabel = new Gtk.Label({
        label: '',
        wrap: true,
        justify: Gtk.Justification.CENTER,
        max_width_chars: 52,
        visible: false,
        use_markup: false,
        css_classes: ['dimmed', 'caption'],
    });
    contentBox.append(noticeLabel);

    const statusPage = new Adw.StatusPage({
        icon_name: iconName,
        title,
        description,
        child: contentBox,
        css_classes: hasDependency ? ['compact'] : [],
    });

    const group = new Adw.PreferencesGroup();
    group.add(statusPage);
    page.add(group);
    window.add(page);

    const showNotice = message => {
        noticeLabel.label = message;
        noticeLabel.visible = Boolean(message);
    };

    const launchScope = tracker.createScope();
    let launchInFlight = false;

    tracker.connect(openBtn, 'clicked', () => {
        if (launchInFlight || tracker.disposed)
            return;
        launchInFlight = true;
        openBtn.sensitive = false;
        showNotice(translate('Opening Nomon Manager…'));

        const cancellable = launchScope.createCancellable();
        launchNomonManager(safeSlug, {cancellable, extensionPath, t: translate})
            .then(result => {
                if (tracker.disposed)
                    return;
                if (result.ok) {
                    showNotice(translate('Opened in Nomon Manager.'));
                    window.add_toast?.(new Adw.Toast({
                        title: translate('Opened {title} in Nomon Manager').replace('{title}', title),
                        use_markup: false,
                    }));
                } else {
                    const fallback = result.reason ||
                        translate('Nomon Manager is unavailable. Run "make ui" from the Nomon repository to edit these settings.');
                    showNotice(fallback);
                    window.add_toast?.(new Adw.Toast({
                        title: translate('Nomon Manager not found'),
                        use_markup: false,
                    }));
                }
            })
            .catch(() => {
                if (tracker.disposed)
                    return;
                showNotice(
                    translate('Nomon Manager is unavailable. Run "make ui" from the Nomon repository to edit these settings.')
                );
            })
            .finally(() => {
                launchInFlight = false;
                if (!tracker.disposed)
                    openBtn.sensitive = true;
            });
    });

    tracker.connect(window, 'destroy', () => {
        tracker.dispose();
    });
}
