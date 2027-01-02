/**
 * tests/runner.js
 *
 * Entry point for the zero-dependency GJS unit test suite.
 * Runs all test suites inside a GLib.MainLoop and exits with 0 on pass or 1 on failure.
 */

import GLib from 'gi://GLib';
import System from 'system';

import {runSuites} from './harness.js';

// Register all test suites
import './harness.test.js';
import './lifecycle.test.js';
import './async.test.js';
import './settings.test.js';
import './mpris.test.js';
import './artUrlLogic.test.js';
import './animatorRelayout.test.js';
import './batteryEfficiency.test.js';
import './workspaceService.test.js';
import './fullscreen.test.js';
import './gnome50Fixes.test.js';
import './islandPolish.test.js';
import './islandBluetooth.test.js';
import './islandWifi.test.js';
import './powerProfile.test.js';
import './pillCustomization.test.js';
import './audioSwitcherAndQuickActions.test.js';
import './keepAwake.test.js';
import './microCapsule.test.js';
import './waveAArchitecture.test.js';
import './waveBIslandShell.test.js';
import './waveCPillSettings.test.js';
import './islandSimplification.test.js';
import './osdDroplet.test.js';
import './insetGeometry.test.js';
import './insetFloatingApps.test.js';
import './insetDecoupling.test.js';
import './dockAutoHide.test.js';
import './bspLayout.test.js';
import './dragSnapAndBspDrop.test.js';
import './fileExtension.test.js';
import './fileArchiveExtract.test.js';
import './clipExtension.test.js';
import './packageUpdates.test.js';
import './packageUpdateService.test.js';
import './manager.test.js';
import './focus.test.js';
import './focusTimerLogic.test.js';
import './focusExportLogic.test.js';
import './salahEngine.test.js';
import './gnome51Compat.test.js';
import './shellMenuAlignment.test.js';
import './updatesChangelog.test.js';
import './shelfExtension.test.js';
import './touchpadExtension.test.js';
import './touchpadCustomActionLogic.test.js';
import './touchpadProfileLogic.test.js';
import './buildInstall.test.js';
import './updateInstall.test.js';
import './securityGates.test.js';
import './docsA11y.test.js';
import './docsPhase6.test.js';
import './solidSecondaryCleanup.test.js';
import './solidCoreCleanup.test.js';
import './mediaSeekAndAudioOutput.test.js';
import './islandAudioInput.test.js';
import './shelfPreview.test.js';
import './shortcutsAndBackup.test.js';
import './managerDiagnosticsLogic.test.js';
import './managerPhase1a.test.js';
import './managerPhase1b.test.js';
import './themeCustomization.test.js';
import './synergyPhase2.test.js';
import './phase3LiveActivityAndProfiles.test.js';
import './phase4SmartTransformsRecipesTtl.test.js';
import './phase5HeatmapAndSilentMode.test.js';
import './commandExtension.test.js';
import './tabbedSettingsAndFallback.test.js';
import './sharedShortcutAndHandoff.test.js';
import './i18n.test.js';
import './managerSettingsCoverage.test.js';
import './uiAccessibilityAndFocus.test.js';
import './unifyIntegrationsTouchpadFocus.test.js';
import './managerCopyLint.test.js';

const loop = new GLib.MainLoop(null, false);
let exitCode = 1;

GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
    runSuites()
        .then(({failed}) => {
            exitCode = failed === 0 ? 0 : 1;
        })
        .catch(err => {
            printerr(`Fatal test runner error: ${err?.message ?? err}`);
            if (err?.stack)
                printerr(err.stack);
            exitCode = 1;
        })
        .finally(() => {
            loop.quit();
        });
    return GLib.SOURCE_REMOVE;
});

loop.run();
System.exit(exitCode);
