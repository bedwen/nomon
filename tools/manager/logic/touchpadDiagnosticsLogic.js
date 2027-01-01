/**
 * tools/manager/logic/touchpadDiagnosticsLogic.js
 *
 * Pure formatting and manual setup command helpers for Nomon Touchpad
 * Physical Surface setup diagnostics in Nomon Manager.
 * Zero GI, GTK, UI, or service imports.
 */

export const TOUCHPAD_UDEV_RULE_PATH = '/etc/udev/rules.d/70-nomon-touchpad.rules';
export const TOUCHPAD_UDEV_GROUP_NAME = 'nomon-touchpad';
export const TOUCHPAD_UDEV_RULE_CONTENT =
    `SUBSYSTEM=="input", KERNEL=="event[0-9]*", ENV{ID_INPUT_TOUCHPAD}=="1", ENV{ID_INPUT_KEYBOARD}!="1", ENV{ID_INPUT_KEY}!="1", ENV{ID_INPUT_TOUCHSCREEN}!="1", GROUP="${TOUCHPAD_UDEV_GROUP_NAME}", MODE="0640"`;

export const TOUCHPAD_UDEV_INSTALL_COMMAND =
    `sudo groupadd -f ${TOUCHPAD_UDEV_GROUP_NAME} && sudo usermod -aG ${TOUCHPAD_UDEV_GROUP_NAME} "$USER" && printf '%s\\n' '${TOUCHPAD_UDEV_RULE_CONTENT}' | sudo tee '${TOUCHPAD_UDEV_RULE_PATH}' >/dev/null && sudo udevadm control --reload-rules && sudo udevadm trigger --subsystem-match=input`;

export const TOUCHPAD_UDEV_REMOVE_COMMAND =
    `sudo rm -f ${TOUCHPAD_UDEV_RULE_PATH} && sudo gpasswd -d "$USER" ${TOUCHPAD_UDEV_GROUP_NAME} 2>/dev/null; sudo groupdel ${TOUCHPAD_UDEV_GROUP_NAME} 2>/dev/null; sudo udevadm control --reload-rules && sudo udevadm trigger --subsystem-match=input`;

/**
 * Format raw async Touchpad setup diagnostics into human-readable labels,
 * tone/icon hints, checklist lines, and copyable manual setup commands.
 *
 * @param {object|null|undefined} result
 * @returns {{
 *   status: 'ok'|'permission-denied'|'no-touchpad'|'missing-helper'|'timeout'|'error',
 *   tone: 'success'|'warning'|'error',
 *   iconName: string,
 *   title: string,
 *   summary: string,
 *   detail: string,
 *   ruleLabel: string,
 *   groupLabel: string,
 *   deviceLabel: string,
 *   needsSetup: boolean,
 *   setupCommand: string,
 *   removeCommand: string,
 * }}
 */
export function formatTouchpadDiagnostics(result) {
    const ruleInstalled = Boolean(result?.ruleInstalled);
    const inGroup = Boolean(result?.inGroup);
    const pendingRelogin = Boolean(result?.pendingRelogin);
    const helperFound = result?.helperFound !== false;
    const probe = result?.probe ?? {};
    const rawStatus = !helperFound
        ? 'missing-helper'
        : (typeof probe.status === 'string' && probe.status
            ? probe.status
            : (typeof probe.reason === 'string' && probe.reason ? probe.reason : 'error'));
    const deviceName = typeof probe.deviceName === 'string' && probe.deviceName.trim()
        ? probe.deviceName.trim()
        : null;
    const errorDetail = typeof probe.errorDetail === 'string' && probe.errorDetail.trim()
        ? probe.errorDetail.trim()
        : null;

    const ruleLabel = ruleInstalled
        ? 'udev rule: Installed'
        : 'udev rule: Not installed';

    let groupLabel = `${TOUCHPAD_UDEV_GROUP_NAME} group: Not joined`;
    if (inGroup)
        groupLabel = `${TOUCHPAD_UDEV_GROUP_NAME} group: Active`;
    else if (pendingRelogin)
        groupLabel = `${TOUCHPAD_UDEV_GROUP_NAME} group: Log out and back in to activate`;

    let deviceLabel = 'Hardware probe: Unavailable';
    if (rawStatus === 'ok' && deviceName)
        deviceLabel = `Touchpad: ${deviceName}`;
    else if (rawStatus === 'ok')
        deviceLabel = 'Touchpad: Accessible';
    else if (rawStatus === 'permission-denied')
        deviceLabel = 'Touchpad: Read access denied';
    else if (rawStatus === 'no-touchpad')
        deviceLabel = 'Touchpad: None detected';
    else if (rawStatus === 'missing-helper')
        deviceLabel = 'Helper: evdev_helper.py not found';
    else if (rawStatus === 'timeout')
        deviceLabel = 'Hardware probe: Timed out';

    const checklist = `${ruleLabel} · ${groupLabel} · ${deviceLabel}`;

    if (rawStatus === 'ok' && probe.accessible !== false) {
        const deviceSummary = deviceName
            ? `Physical touchpad detected (${deviceName}).`
            : 'Physical touchpad read access verified.';
        return {
            status: 'ok',
            tone: 'success',
            iconName: 'emblem-ok-symbolic',
            title: 'Physical Surface Ready',
            summary: deviceSummary,
            detail: `${deviceSummary}\n${checklist}`,
            ruleLabel,
            groupLabel,
            deviceLabel,
            needsSetup: false,
            setupCommand: TOUCHPAD_UDEV_INSTALL_COMMAND,
            removeCommand: TOUCHPAD_UDEV_REMOVE_COMMAND,
        };
    }

    if (rawStatus === 'permission-denied') {
        if (ruleInstalled && pendingRelogin && !inGroup) {
            const summary = `Your user is in ${TOUCHPAD_UDEV_GROUP_NAME}, but this session does not have the group active yet. Log out and back in once to enable Physical Surface mode.`;
            return {
                status: 'permission-denied',
                tone: 'warning',
                iconName: 'dialog-warning-symbolic',
                title: 'Log Out & Back In Required',
                summary,
                detail: `${summary}\n${checklist}`,
                ruleLabel,
                groupLabel,
                deviceLabel,
                needsSetup: false,
                setupCommand: TOUCHPAD_UDEV_INSTALL_COMMAND,
                removeCommand: TOUCHPAD_UDEV_REMOVE_COMMAND,
            };
        }

        const summary = !ruleInstalled || !inGroup
            ? 'Read-only udev access is not active yet. Copy and run the manual setup command below in a terminal, then log out and back in.'
            : 'The udev rule and group are present, but touchpad read access was still denied. Reload udev rules or log out and back in.';

        return {
            status: 'permission-denied',
            tone: 'warning',
            iconName: 'dialog-warning-symbolic',
            title: 'Permission Setup Needed',
            summary,
            detail: `${summary}\n${checklist}`,
            ruleLabel,
            groupLabel,
            deviceLabel,
            needsSetup: true,
            setupCommand: TOUCHPAD_UDEV_INSTALL_COMMAND,
            removeCommand: TOUCHPAD_UDEV_REMOVE_COMMAND,
        };
    }

    if (rawStatus === 'no-touchpad') {
        const summary = 'No compatible evdev touchpad device was detected. Zero-Root Gesture mode remains available without udev setup.';
        return {
            status: 'no-touchpad',
            tone: 'warning',
            iconName: 'dialog-information-symbolic',
            title: 'No Touchpad Detected',
            summary,
            detail: `${summary}\n${checklist}`,
            ruleLabel,
            groupLabel,
            deviceLabel,
            needsSetup: !ruleInstalled || !inGroup,
            setupCommand: TOUCHPAD_UDEV_INSTALL_COMMAND,
            removeCommand: TOUCHPAD_UDEV_REMOVE_COMMAND,
        };
    }

    if (rawStatus === 'missing-helper') {
        const summary = 'The read-only evdev_helper.py script was not found. Reinstall or update Nomon Touchpad in Nomon Manager.';
        return {
            status: 'missing-helper',
            tone: 'error',
            iconName: 'dialog-error-symbolic',
            title: 'Helper Script Missing',
            summary,
            detail: `${summary}\n${checklist}`,
            ruleLabel,
            groupLabel,
            deviceLabel,
            needsSetup: false,
            setupCommand: TOUCHPAD_UDEV_INSTALL_COMMAND,
            removeCommand: TOUCHPAD_UDEV_REMOVE_COMMAND,
        };
    }

    if (rawStatus === 'timeout') {
        const summary = 'The one-shot hardware probe timed out before responding. Retry the check or switch to Zero-Root Gesture mode.';
        return {
            status: 'timeout',
            tone: 'warning',
            iconName: 'dialog-warning-symbolic',
            title: 'Hardware Probe Timed Out',
            summary,
            detail: `${summary}\n${checklist}`,
            ruleLabel,
            groupLabel,
            deviceLabel,
            needsSetup: false,
            setupCommand: TOUCHPAD_UDEV_INSTALL_COMMAND,
            removeCommand: TOUCHPAD_UDEV_REMOVE_COMMAND,
        };
    }

    const summary = errorDetail
        ? `Hardware probe failed: ${errorDetail}`
        : 'Hardware probe encountered an error. Verify python3 is available and review the manual setup command below.';
    return {
        status: 'error',
        tone: 'error',
        iconName: 'dialog-error-symbolic',
        title: 'Hardware Probe Failed',
        summary,
        detail: `${summary}\n${checklist}`,
        ruleLabel,
        groupLabel,
        deviceLabel,
        needsSetup: !ruleInstalled || !inGroup,
        setupCommand: TOUCHPAD_UDEV_INSTALL_COMMAND,
        removeCommand: TOUCHPAD_UDEV_REMOVE_COMMAND,
    };
}
