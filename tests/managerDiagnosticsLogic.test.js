/**
 * tests/managerDiagnosticsLogic.test.js
 *
 * Unit and integration tests for Nomon Manager diagnostics & error recovery:
 * - Pure Markdown diagnostics report formatting and /home/<user> -> ~/ redaction
 * - Handling of missing/empty fields and multi-extension status summaries
 * - SystemInfoService and ShellDbusService.getShellVersion() read-only collection
 * - NomonManagerApp diagnostics copy flows and detailSections error recovery UI state
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    assert,
    assertEqual,
    describe,
    test,
} from './harness.js';
import {readTextFile} from '../shared/async.js';
import {ResourceTracker} from '../shared/lifecycle.js';
import {
    formatDiagnosticsReport,
    redactHomePaths,
} from '../tools/manager/logic/diagnosticsLogic.js';
import {EXT_STATE, mergeAndSortExtensions} from '../tools/manager/logic/extensionModel.js';
import {
    TOUCHPAD_UDEV_GROUP_NAME,
    TOUCHPAD_UDEV_INSTALL_COMMAND,
    TOUCHPAD_UDEV_RULE_PATH,
    formatTouchpadDiagnostics,
} from '../tools/manager/logic/touchpadDiagnosticsLogic.js';
import {ShellDbusService} from '../tools/manager/services/shellDbusService.js';
import {SystemInfoService} from '../tools/manager/services/systemInfoService.js';
import {
    TouchpadDiagnosticsService,
    parseTouchpadProbeStdout,
} from '../tools/manager/services/touchpadDiagnosticsService.js';
import {NomonManagerApp} from '../tools/manager.js';
import {syncHeroSection} from '../tools/manager/ui/detailSections.js';

describe('Nomon Manager - Pure Diagnostics Formatting & Home Path Redaction', () => {
    test('redactHomePaths() redacts /home/<user>, /var/home/<user>, file:// URIs, and explicit $HOME to ~/', () => {
        assertEqual(
            redactHomePaths('/home/alice/.local/share/gnome-shell/extensions/island@nomon.local'),
            '~/.local/share/gnome-shell/extensions/island@nomon.local'
        );
        assertEqual(
            redactHomePaths('Error at file:///home/bob/.local/share/gnome-shell/extensions/clip@nomon.local/extension.js:42'),
            'Error at file://~/.local/share/gnome-shell/extensions/clip@nomon.local/extension.js:42'
        );
        assertEqual(
            redactHomePaths('OSTree path /var/home/carol/.config/nomon/settings.json failed'),
            'OSTree path ~/.config/nomon/settings.json failed'
        );
        assertEqual(
            redactHomePaths('HOME=/home/alice and dir "/home/alice"'),
            'HOME=~/ and dir "~/"'
        );
        assertEqual(
            redactHomePaths('Custom home /srv/users/dana/.local/share/ext', '/srv/users/dana/'),
            'Custom home ~/.local/share/ext'
        );

        // Must not corrupt root or unrelated system paths
        assertEqual(redactHomePaths('/usr/bin/gnome-shell', '/'), '/usr/bin/gnome-shell');
        assertEqual(redactHomePaths(null), '');
        assertEqual(redactHomePaths(undefined), '');
        assertEqual(redactHomePaths(''), '');
    });

    test('formatDiagnosticsReport() formats complete system, focused extension, multi-extension summary, and redacted logs', () => {
        const report = formatDiagnosticsReport({
            appVersion: 'Nomon Manager 1.0',
            osName: 'Fedora Linux 42 (Workstation Edition)',
            gnomeShellVersion: '50.1',
            sessionType: 'wayland',
            homeDir: '/home/alex',
            focusExtension: {
                uuid: 'island@nomon.local',
                displayName: 'Island',
                versionLabel: 'v2.3',
                status: {
                    label: 'Error',
                    hasError: true,
                    errorText: 'Failed loading /home/alex/.local/share/gnome-shell/extensions/island@nomon.local/extension.js',
                },
            },
            extensions: [
                {
                    uuid: 'island@nomon.local',
                    versionLabel: 'v2.3',
                    status: {
                        label: 'Error',
                        errorText: 'Missing file in /home/alex/.local/share/gnome-shell/extensions/island@nomon.local',
                    },
                },
                {
                    uuid: 'inset@nomon.local',
                    versionLabel: 'v1.4',
                    status: {label: 'Enabled'},
                },
                {
                    uuid: 'clip@nomon.local',
                    versionLabel: 'v1.1',
                    status: {label: 'Disabled'},
                },
            ],
            recentLogs: [
                'JS ERROR: Extension island@nomon.local: Error: Cannot open /home/alex/.cache/nomon/state.json',
                'Stack trace: @file:///home/alex/.local/share/gnome-shell/extensions/island@nomon.local/extension.js:18',
            ],
        });

        assert(report.includes('## Nomon Manager Diagnostics'), 'report must contain main heading');
        assert(report.includes('- **App Version:** Nomon Manager 1.0'), 'report must include app version');
        assert(report.includes('- **OS:** Fedora Linux 42 (Workstation Edition)'), 'report must include OS name');
        assert(report.includes('- **GNOME Shell:** 50.1'), 'report must include GNOME Shell version');
        assert(report.includes('- **Session Type:** wayland'), 'report must include session type');

        assert(report.includes('### Focused Extension'), 'report must include focused extension section');
        assert(report.includes('- **Name:** Island'), 'report must include focused extension name');
        assert(report.includes('- **UUID:** `island@nomon.local`'), 'report must include focused extension UUID');
        assert(report.includes('- **Status:** Error'), 'report must include focused extension status');
        assert(
            report.includes('~/.local/share/gnome-shell/extensions/island@nomon.local/extension.js'),
            'focused extension error path must be redacted to ~/'
        );

        assert(report.includes('### Installed Nomon Extensions'), 'report must include extensions section');
        assert(report.includes('- `inset@nomon.local` (v1.4) — Enabled'), 'report must summarize enabled extension');
        assert(report.includes('- `clip@nomon.local` (v1.1) — Disabled'), 'report must summarize disabled extension');

        assert(report.includes('### Recent Logs'), 'report must include logs section');
        assert(report.includes('~/.cache/nomon/state.json'), 'log paths must be redacted to ~/');
        assert(report.includes('file://~/.local/share/gnome-shell/extensions/island@nomon.local/extension.js:18'), 'file:// URI must be redacted');
        assert(!report.includes('/home/alex'), 'username path must never appear anywhere in report');
    });

    test('formatDiagnosticsReport() handles missing/empty fields and backticks inside logs gracefully', () => {
        const minimal = formatDiagnosticsReport({});
        assert(minimal.includes('- **App Version:** Unknown'), 'missing appVersion falls back to Unknown');
        assert(minimal.includes('- **OS:** Unknown'), 'missing osName falls back to Unknown');
        assert(minimal.includes('- **GNOME Shell:** Unavailable'), 'missing gnomeShellVersion falls back to Unavailable');
        assert(minimal.includes('- **Session Type:** Unknown'), 'missing sessionType falls back to Unknown');
        assert(minimal.includes('- None detected.'), 'empty extensions renders fallback');
        assert(!minimal.includes('### Focused Extension'), 'absent focusExtension omits focused section');
        assert(!minimal.includes('### Recent Logs'), 'empty recentLogs omits logs section');

        const withBackticks = formatDiagnosticsReport({
            recentLogs: 'Before\n```js\nconst x = "/home/tester/file";\n```\nAfter',
        });
        assert(withBackticks.includes('````text'), 'fenced block widens beyond triple backticks');
        assert(withBackticks.includes('const x = "~/file";'), 'paths inside fenced logs are redacted');
        assert(!withBackticks.includes('/home/tester'), 'username must not leak');
    });
});

describe('Nomon Manager - SystemInfoService & ShellDbusService.getShellVersion()', () => {
    test('ShellDbusService.getShellVersion() reads ShellVersion via existing proxy without spawning shells', async () => {
        const tracker = new ResourceTracker();
        let calledMethod = null;
        let calledParams = null;

        const fakeProxy = {
            g_name_owner: ':1.42',
            connect: () => 1,
            disconnect: () => {},
            get_cached_property: () => null,
            call: async (method, params) => {
                calledMethod = method;
                calledParams = params?.deepUnpack?.();
                return new GLib.Variant('(v)', [new GLib.Variant('s', '50.2')]);
            },
        };

        const service = new ShellDbusService(tracker, {
            createProxy: async () => fakeProxy,
        });
        assertEqual(await service.getShellVersion(), null);

        await service.connect();
        const version = await service.getShellVersion();
        assertEqual(version, '50.2');
        assertEqual(calledMethod, 'org.freedesktop.DBus.Properties.Get');
        assertEqual(calledParams[1], 'ShellVersion');

        service.dispose();
        tracker.dispose();
    });

    test('SystemInfoService.collect() gathers OS, Shell version, session type, and installed extensions only', async () => {
        const infoService = new SystemInfoService({
            shellService: {
                getShellVersion: async () => '50.0',
            },
            appVersion: 'Nomon Manager Test',
            getOsInfo: key => (key === 'PRETTY_NAME' ? 'Ubuntu 25.04' : null),
            getenv: key => (key === 'XDG_SESSION_TYPE' ? 'wayland' : null),
            getHomeDir: () => '/home/sampleuser',
        });

        const merged = mergeAndSortExtensions(
            [
                {
                    slug: 'island',
                    installedOnDisk: true,
                    meta: {uuid: 'island@nomon.local', name: 'Nomon Island', version: 2},
                },
                {
                    slug: 'shelf',
                    installedOnDisk: false,
                    meta: {uuid: 'shelf@nomon.local', name: 'Nomon Shelf', version: 1},
                },
            ],
            {
                'island@nomon.local': {
                    state: new GLib.Variant('i', EXT_STATE.ERROR),
                    enabled: new GLib.Variant('b', true),
                    error: new GLib.Variant('s', 'Boom in /home/sampleuser/test.js'),
                },
            },
            {shellConnected: true}
        );

        const island = merged.find(e => e.uuid === 'island@nomon.local');
        assertEqual(island.enabled, true);

        const collected = await infoService.collect({
            extensions: merged,
            focusExtension: island,
            recentLogs: 'Log line /home/sampleuser/log.txt',
        });

        assertEqual(collected.appVersion, 'Nomon Manager Test');
        assertEqual(collected.osName, 'Ubuntu 25.04');
        assertEqual(collected.gnomeShellVersion, '50.0');
        assertEqual(collected.sessionType, 'wayland');
        assertEqual(collected.homeDir, '/home/sampleuser');
        assertEqual(collected.extensions.length, 1);
        assertEqual(collected.extensions[0].uuid, 'island@nomon.local');

        const report = formatDiagnosticsReport(collected);
        assert(report.includes('Ubuntu 25.04'), 'report includes OS');
        assert(report.includes('50.0'), 'report includes GNOME Shell version');
        assert(report.includes('~/test.js'), 'error path redacted');
        assert(report.includes('~/log.txt'), 'log path redacted');
        assert(!report.includes('/home/sampleuser'), 'home path never leaks');
    });
});

describe('Nomon Manager - Diagnostics Copy Flows & Error Recovery UI Contracts', () => {
    test('NomonManagerApp copies system diagnostics, extension diagnostics, and wires Copy with System Info in logs dialog', async () => {
        let copiedText = null;
        const toasts = [];
        let logsDialogCall = null;

        const fakeSystemInfo = new SystemInfoService({
            shellService: {getShellVersion: async () => '50.3'},
            appVersion: 'Nomon Manager',
            getOsInfo: key => (key === 'PRETTY_NAME' ? 'Arch Linux' : null),
            getenv: key => (key === 'XDG_SESSION_TYPE' ? 'wayland' : null),
            getHomeDir: () => '/home/devuser',
        });

        const app = new NomonManagerApp('/tmp', {
            systemInfo: fakeSystemInfo,
            exec: async argv => {
                if (argv[0] === 'journalctl') {
                    return {
                        ok: true,
                        exitStatus: 0,
                        stdout: [
                            'unrelated line',
                            'JS ERROR: island@nomon.local failed at /home/devuser/.local/share/gnome-shell/extensions/island@nomon.local/extension.js:9',
                        ].join('\n'),
                        stderr: '',
                    };
                }
                return {ok: true, exitStatus: 0, stdout: '', stderr: ''};
            },
        });

        const erroredExt = {
            uuid: 'island@nomon.local',
            name: 'Nomon Island',
            displayName: 'Island',
            versionLabel: 'v2',
            installedOnDisk: true,
            enabled: true,
            status: {
                key: 'error',
                label: 'Error',
                isInstalled: true,
                isActive: false,
                hasError: true,
                errorText: 'TypeError in /home/devuser/ext.js',
            },
        };
        app._extensions = [erroredExt];
        app._window = {
            copyToClipboard: text => {
                copiedText = text;
                return true;
            },
            showToast: msg => toasts.push(msg),
            showLogsDialog: (title, output, options) => {
                logsDialogCall = {title, output, options};
            },
            withActionLoading: async (_key, fn) => fn(),
        };

        // 1. Global Copy System Diagnostics
        await app._handleCopySystemDiagnostics();
        assert(typeof copiedText === 'string' && copiedText.includes('Arch Linux'), 'global diagnostics copied');
        assert(copiedText.includes('50.3'), 'global diagnostics includes shell version');
        assert(!copiedText.includes('/home/devuser'), 'global diagnostics redacts home path');
        assert(toasts.some(t => t.includes('System diagnostics copied')), 'toast shown for system diagnostics');

        // 2. Per-extension Copy Diagnostics (error card action)
        copiedText = null;
        await app._handleCopyExtensionDiagnostics(erroredExt);
        assert(copiedText.includes('### Focused Extension'), 'extension diagnostics includes focused extension');
        assert(copiedText.includes('~/ext.js'), 'extension error path redacted');
        assert(copiedText.includes('~/.local/share/gnome-shell/extensions/island@nomon.local/extension.js:9'), 'journal path redacted');
        assert(!copiedText.includes('/home/devuser'), 'no username leaked');
        assert(toasts.some(t => t.includes('Diagnostics report copied')), 'toast shown for extension diagnostics');

        // 3. Logs dialog Copy with System Info callback
        await app._handleShowLogs(erroredExt);
        assert(logsDialogCall !== null, 'showLogsDialog should be called');
        assertEqual(typeof logsDialogCall.options?.onCopyWithSystemInfo, 'function');
        const dialogReport = await logsDialogCall.options.onCopyWithSystemInfo(logsDialogCall.output);
        assert(dialogReport.includes('### System'), 'logs dialog system report includes system section');
        assert(dialogReport.includes('### Recent Logs'), 'logs dialog system report includes logs');
        assert(!dialogReport.includes('/home/devuser'), 'logs dialog system report redacts home path');

        app._onShutdown();
    });

    test('syncHeroSection() shows Disable Extension only when errored and currently enabled, and respects sensitivity', () => {
        const makeLabel = () => ({
            _label: '',
            visible: true,
            get_label() {
                return this._label;
            },
            set_label(v) {
                this._label = v;
            },
            add_css_class() {},
            remove_css_class() {},
            has_css_class() {
                return false;
            },
        });
        const makeBtn = () => ({
            visible: true,
            sensitive: true,
            set_tooltip_text() {},
            update_property() {},
        });

        const widgets = {
            heroName: makeLabel(),
            heroBadgePill: makeLabel(),
            heroVersionPill: makeLabel(),
            heroStatusPill: makeLabel(),
            heroUuid: makeLabel(),
            heroDescription: makeLabel(),
            heroStatusDetail: makeLabel(),
            errorBox: {visible: false},
            errorBody: makeLabel(),
            errorCopyDiagBtn: makeBtn(),
            errorViewLogsBtn: makeBtn(),
            errorDisableBtn: makeBtn(),
        };

        const enabledErroredExt = {
            uuid: 'island@nomon.local',
            name: 'Nomon Island',
            displayName: 'Island',
            versionLabel: 'v2',
            description: 'Test',
            enabled: true,
            status: {
                key: 'error',
                label: 'Error',
                tone: 'error',
                detail: 'Error detail',
                errorText: 'ReferenceError: x is not defined',
                hasError: true,
                isActive: false,
            },
        };

        syncHeroSection(widgets, enabledErroredExt, null, {shellConnected: true});
        assertEqual(widgets.errorBox.visible, true);
        assertEqual(widgets.errorDisableBtn.visible, true);
        assertEqual(widgets.errorDisableBtn.sensitive, true);

        // Disconnected shell disables the recovery disable button
        syncHeroSection(widgets, enabledErroredExt, null, {shellConnected: false});
        assertEqual(widgets.errorDisableBtn.visible, true);
        assertEqual(widgets.errorDisableBtn.sensitive, false);

        // Errored but not currently enabled hides Disable Extension button
        const disabledErroredExt = {...enabledErroredExt, enabled: false};
        syncHeroSection(widgets, disabledErroredExt, null, {shellConnected: true});
        assertEqual(widgets.errorBox.visible, true);
        assertEqual(widgets.errorDisableBtn.visible, false);

        // Healthy extension hides errorBox and Disable Extension button
        const healthyExt = {
            ...enabledErroredExt,
            status: {
                key: 'enabled',
                label: 'Enabled',
                tone: 'enabled',
                detail: 'Running',
                errorText: '',
                hasError: false,
                isActive: true,
            },
        };
        syncHeroSection(widgets, healthyExt, null, {shellConnected: true});
        assertEqual(widgets.errorBox.visible, false);
        assertEqual(widgets.errorDisableBtn.visible, false);
    });

    test('Manager UI modules wire Copy, Copy with System Info, error recovery buttons, and Copy System Diagnostics menu item', async () => {
        const dialogsSrc = await readTextFile('tools/manager/ui/dialogs.js');
        const detailSrc = await readTextFile('tools/manager/ui/detailSections.js');
        const sidebarSrc = await readTextFile('tools/manager/ui/sidebarPane.js');

        assert(dialogsSrc.includes('get_clipboard'), 'dialogs.js uses native GDK clipboard API');
        assert(dialogsSrc.includes("label: 'Copy'"), 'dialogs.js adds Copy button to logs header bar');
        assert(dialogsSrc.includes("label: 'Copy with System Info'"), 'dialogs.js supports Copy with System Info');

        assert(detailSrc.includes("label: 'Copy Diagnostics'"), 'detailSections.js adds Copy Diagnostics button');
        assert(detailSrc.includes("label: 'View Logs'"), 'detailSections.js adds View Logs button');
        assert(detailSrc.includes("label: 'Disable Extension'"), 'detailSections.js adds Disable Extension button');

        assert(sidebarSrc.includes("label: 'Copy System Diagnostics'"), 'sidebarPane.js adds Copy System Diagnostics menu item');
    });
});

describe('Nomon Manager - Touchpad Async Setup Diagnostics', () => {
    test('formatTouchpadDiagnostics() translates ok, permission-denied, pending relogin, no-touchpad, missing-helper, timeout, and error states', () => {
        const ok = formatTouchpadDiagnostics({
            ruleInstalled: true,
            inGroup: true,
            helperFound: true,
            probe: {status: 'ok', accessible: true, deviceName: 'ELAN Precision Touchpad'},
        });
        assertEqual(ok.status, 'ok');
        assertEqual(ok.tone, 'success');
        assertEqual(ok.needsSetup, false);
        assert(ok.detail.includes('ELAN Precision Touchpad'), 'ok detail includes detected device name');
        assertEqual(ok.setupCommand, TOUCHPAD_UDEV_INSTALL_COMMAND);

        const permDenied = formatTouchpadDiagnostics({
            ruleInstalled: false,
            inGroup: false,
            helperFound: true,
            probe: {status: 'permission-denied', accessible: false},
        });
        assertEqual(permDenied.status, 'permission-denied');
        assertEqual(permDenied.tone, 'warning');
        assertEqual(permDenied.needsSetup, true);
        assert(permDenied.title.includes('Permission'), 'permission-denied has clear title');

        const pendingRelogin = formatTouchpadDiagnostics({
            ruleInstalled: true,
            inGroup: false,
            pendingRelogin: true,
            helperFound: true,
            probe: {status: 'permission-denied', accessible: false},
        });
        assertEqual(pendingRelogin.status, 'permission-denied');
        assertEqual(pendingRelogin.needsSetup, false);
        assert(pendingRelogin.title.includes('Log Out'), 'pending relogin instructs user to log out and back in');

        const noTp = formatTouchpadDiagnostics({
            ruleInstalled: true,
            inGroup: true,
            helperFound: true,
            probe: {status: 'no-touchpad', accessible: false},
        });
        assertEqual(noTp.status, 'no-touchpad');
        assertEqual(noTp.needsSetup, false);
        assert(noTp.detail.includes('Gesture mode'), 'no-touchpad mentions Gesture mode');

        const missingHelper = formatTouchpadDiagnostics({
            ruleInstalled: true,
            inGroup: true,
            helperFound: false,
            probe: {status: 'missing-helper', accessible: false},
        });
        assertEqual(missingHelper.status, 'missing-helper');
        assertEqual(missingHelper.tone, 'error');

        const timeout = formatTouchpadDiagnostics({
            ruleInstalled: true,
            inGroup: true,
            helperFound: true,
            probe: {status: 'timeout', accessible: false},
        });
        assertEqual(timeout.status, 'timeout');
        assertEqual(timeout.tone, 'warning');

        const err = formatTouchpadDiagnostics({
            ruleInstalled: false,
            inGroup: false,
            helperFound: true,
            probe: {status: 'error', accessible: false, errorDetail: 'python3 unavailable'},
        });
        assertEqual(err.status, 'error');
        assertEqual(err.tone, 'error');
        assert(err.detail.includes('python3 unavailable'), 'error state surfaces errorDetail');
    });

    test('TouchpadDiagnosticsService runs async rule, group, and one-shot probe checks with cancellation and timeout handling', async () => {
        const parsed = parseTouchpadProbeStdout(
            '{"type":"ready","version":1}\n{"type":"probe","foundNodes":3,"accessible":true,"deviceName":"Test Pad","reason":"ok","aspectRatio":1.6}\n'
        );
        assertEqual(parsed.deviceName, 'Test Pad');
        assertEqual(parsed.reason, 'ok');

        // 1. Healthy physical setup
        const okService = new TouchpadDiagnosticsService({
            helperCandidates: ['/opt/touchpad/evdev_helper.py'],
            checkFileExists: async path =>
                path === TOUCHPAD_UDEV_RULE_PATH || path === '/opt/touchpad/evdev_helper.py',
            exec: async argv => {
                if (argv[0] === 'id' && argv[1] === '-nG')
                    return {ok: true, stdout: `users wheel ${TOUCHPAD_UDEV_GROUP_NAME}\n`, stderr: ''};
                return {ok: false, stdout: '', stderr: ''};
            },
            runHelperProbe: async () => ({
                ok: true,
                stdout: '{"type":"ready","version":1}\n{"type":"probe","foundNodes":2,"accessible":true,"deviceName":"Synaptics Touchpad","reason":"ok","aspectRatio":1.62}\n',
                stderr: '',
                timedOut: false,
            }),
        });

        const okRes = await okService.diagnose();
        assertEqual(okRes.ruleInstalled, true);
        assertEqual(okRes.inGroup, true);
        assertEqual(okRes.helperFound, true);
        assertEqual(okRes.probe.status, 'ok');
        assertEqual(okRes.probe.accessible, true);
        assertEqual(okRes.probe.deviceName, 'Synaptics Touchpad');

        // 2. Pending relogin + permission-denied
        const reloginService = new TouchpadDiagnosticsService({
            helperCandidates: ['/opt/touchpad/evdev_helper.py'],
            checkFileExists: async () => true,
            getUserName: () => 'sampleuser',
            exec: async argv => {
                if (argv.length === 2)
                    return {ok: true, stdout: 'users wheel\n', stderr: ''};
                return {ok: true, stdout: `users wheel ${TOUCHPAD_UDEV_GROUP_NAME}\n`, stderr: ''};
            },
            runHelperProbe: async () => ({
                ok: true,
                stdout: '{"type":"probe","foundNodes":2,"accessible":false,"deviceName":null,"reason":"permission-denied"}\n',
                stderr: '',
                timedOut: false,
            }),
        });
        const reloginRes = await reloginService.diagnose();
        assertEqual(reloginRes.inGroup, false);
        assertEqual(reloginRes.pendingRelogin, true);
        assertEqual(reloginRes.probe.status, 'permission-denied');

        // 3. Missing helper script
        const missingService = new TouchpadDiagnosticsService({
            helperCandidates: ['/nonexistent/evdev_helper.py'],
            checkFileExists: async () => false,
            exec: async () => ({ok: true, stdout: 'users\n', stderr: ''}),
        });
        const missingRes = await missingService.diagnose();
        assertEqual(missingRes.helperFound, false);
        assertEqual(missingRes.probe.status, 'missing-helper');

        // 4. Probe timeout
        const timeoutService = new TouchpadDiagnosticsService({
            helperCandidates: ['/opt/touchpad/evdev_helper.py'],
            checkFileExists: async () => true,
            exec: async () => ({ok: true, stdout: `${TOUCHPAD_UDEV_GROUP_NAME}\n`, stderr: ''}),
            runHelperProbe: async () => ({ok: false, stdout: '', stderr: '', timedOut: true}),
        });
        const timeoutRes = await timeoutService.diagnose();
        assertEqual(timeoutRes.probe.status, 'timeout');

        // 5. Pre-cancelled Gio.Cancellable rejects cleanly with CANCELLED
        const cancellable = new Gio.Cancellable();
        cancellable.cancel();
        let caughtCancelled = false;
        try {
            await okService.diagnose({cancellable});
        } catch (err) {
            caughtCancelled = Boolean(err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED));
        }
        assertEqual(caughtCancelled, true, 'Cancelled diagnose() must reject with Gio.IOErrorEnum.CANCELLED');
    });
});
