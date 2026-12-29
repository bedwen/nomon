/**
 * extensions/touchpad/services/actions/customActions.js
 *
 * Domain action handler for user-defined keyboard shortcut (`key:`) and safe
 * argument-parsed command (`cmd:`) actions. Never invokes a shell wrapper.
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {resolveActionMetadata} from '../../logic/actionRegistryLogic.js';
import {
    buildKeyChordSequence,
    parseCommandAction,
    parseKeyAction,
} from '../../logic/customActionLogic.js';

function defaultSpawnCommand(argv) {
    Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
}

/**
 * Create the action handler for `key:` and `cmd:` custom actions.
 *
 * @param {object} [options]
 * @param {((sequence: Array<{timeUs: number, keycode: number, pressed: boolean}>) => boolean)|null} [options.onDispatchKeyChord=null]
 * @param {((argv: string[]) => void)|null} [options.spawnCommand=null]
 * @param {((rawCmd: string) => [boolean, string[]])|null} [options.parseArgv=null]
 * @param {(() => number)|null} [options.nowUs=null]
 * @returns {object}
 */
export function createCustomActions({
    onDispatchKeyChord = null,
    spawnCommand = null,
    parseArgv = null,
    nowUs = null,
} = {}) {
    let dispatchKeyChord = onDispatchKeyChord ?? null;
    let spawn = typeof spawnCommand === 'function' ? spawnCommand : defaultSpawnCommand;
    let splitArgv = typeof parseArgv === 'function'
        ? parseArgv
        : rawCmd => GLib.shell_parse_argv(rawCmd);
    let getNowUs = typeof nowUs === 'function' ? nowUs : () => GLib.get_monotonic_time();

    const executeKeyAction = actionId => {
        const parsed = parseKeyAction(actionId);
        if (!parsed.ok) {
            console.warn(`Nomon Touchpad: invalid key action (${parsed.reason})`);
            return null;
        }

        const sequence = buildKeyChordSequence(parsed, getNowUs());
        if (sequence.length === 0 || typeof dispatchKeyChord !== 'function')
            return null;

        // Do not close the modal before dispatching: ModalSessionService.dispatchKeyChord
        // requires the session to remain open while it pops/re-acquires the grab.
        const dispatched = dispatchKeyChord(sequence);
        if (dispatched === false)
            return null;

        const meta = resolveActionMetadata(parsed.normalized);
        return {
            label: meta?.label ?? parsed.key,
            valueText: 'Shortcut',
            iconName: meta?.iconName ?? 'input-keyboard-symbolic',
        };
    };

    const executeCommandAction = actionId => {
        const parsed = parseCommandAction(actionId);
        if (!parsed.ok) {
            console.warn(`Nomon Touchpad: invalid command action (${parsed.reason})`);
            return null;
        }

        let argv = null;
        try {
            const [ok, parsedArgv] = splitArgv(parsed.command);
            if (!ok || !Array.isArray(parsedArgv) || parsedArgv.length === 0) {
                console.warn('Nomon Touchpad: command parsed to empty arguments');
                return null;
            }
            argv = parsedArgv.map(part => String(part));
        } catch (err) {
            console.warn(`Nomon Touchpad: failed to parse command arguments: ${err?.message ?? err}`);
            return null;
        }

        try {
            spawn(argv);
        } catch (err) {
            console.warn(`Nomon Touchpad: failed to spawn command: ${err?.message ?? err}`);
            return null;
        }

        const meta = resolveActionMetadata(actionId);
        return {
            label: meta?.label ?? argv[0],
            valueText: 'Run',
            iconName: meta?.iconName ?? 'utilities-terminal-symbolic',
        };
    };

    return {
        actionIds: [],
        prefixes: ['key:', 'cmd:'],

        executeTile(actionId) {
            if (typeof actionId !== 'string')
                return null;
            if (actionId.startsWith('key:'))
                return executeKeyAction(actionId);
            if (actionId.startsWith('cmd:'))
                return executeCommandAction(actionId);
            return null;
        },

        getState(actionId) {
            const meta = resolveActionMetadata(actionId);
            if (!meta)
                return null;
            return {
                label: meta.label,
                valueText: '',
                level: 0,
                active: false,
                iconName: meta.iconName,
            };
        },

        dispose() {
            dispatchKeyChord = null;
            spawn = null;
            splitArgv = null;
            getNowUs = null;
        },
    };
}
