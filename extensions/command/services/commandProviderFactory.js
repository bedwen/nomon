/**
 * extensions/command/services/commandProviderFactory.js
 *
 * Factory that builds and wires the Nomon Command `ProviderRegistry` with all
 * built-in and optional companion providers. Pure service-layer composition:
 * depends only on `../logic/` modules and injected services (zero `../ui/`
 * imports).
 */

import {evaluateExpression} from '../logic/calculatorLogic.js';
import {
    COMMAND_CATEGORIES,
    scoreCandidateFields,
} from '../logic/commandQueryLogic.js';
import {ProviderRegistry} from '../logic/providerRegistryLogic.js';
import {parseAndConvertUnits} from '../logic/unitConverterLogic.js';

/**
 * Creates a configured `ProviderRegistry` for Nomon Command.
 *
 * @param {object} deps
 * @param {object} deps.settings GSettings-compatible settings object.
 * @param {object} deps.appWindowService App & window launcher/clipboard service.
 * @param {object} deps.systemActionsService System actions provider service.
 * @param {object} deps.companions Companion bridge service.
 * @param {(rawPath: string) => string|null} [deps.normalizeFileUri] Local file URI normalizer.
 * @returns {ProviderRegistry}
 */
export function createCommandProviderRegistry({
    settings,
    appWindowService,
    systemActionsService,
    companions,
    normalizeFileUri = () => null,
}) {
    const registry = new ProviderRegistry();

    // 1. Inline Calculator
    registry.register({
        id: 'calculator',
        category: COMMAND_CATEGORIES.CALCULATOR,
        priority: 400,
        isEnabled: () => settings.get_boolean('enable-calculator'),
        query: parsed => {
            const explicit = parsed.category === COMMAND_CATEGORIES.CALCULATOR;
            const evalRes = evaluateExpression(parsed.term, {explicit});
            if (!evalRes.ok)
                return [];
            return [{
                id: `calc:${evalRes.formatted}`,
                category: COMMAND_CATEGORIES.CALCULATOR,
                title: `= ${evalRes.formatted}`,
                subtitle: `${evalRes.expression} — Press Enter to copy result`,
                iconName: 'accessories-calculator-symbolic',
                badge: 'Copy',
                copyText: evalRes.formatted,
                score: 1200,
                execute: () => {
                    const copied = appWindowService.copyText(evalRes.formatted) !== false;
                    return copied
                        ? {ok: true, message: `Copied ${evalRes.formatted} to clipboard`, keepOpen: true}
                        : {ok: false, message: 'Failed to copy calculation result to clipboard', keepOpen: true};
                },
            }];
        },
    });

    // 2. Offline Universal Unit Converter
    registry.register({
        id: 'units',
        category: COMMAND_CATEGORIES.UNITS,
        priority: 380,
        isEnabled: () => settings.get_boolean('enable-units'),
        query: parsed => {
            const conv = parseAndConvertUnits(parsed.term);
            if (!conv.ok)
                return [];
            return [{
                id: `unit:${conv.formattedDisplay}`,
                category: COMMAND_CATEGORIES.UNITS,
                title: conv.formattedDisplay,
                subtitle: `${conv.summary} — Press Enter to copy`,
                iconName: 'preferences-other-symbolic',
                badge: conv.dimension,
                copyText: conv.formattedDisplay,
                score: 1180,
                execute: () => {
                    const copied = appWindowService.copyText(conv.formattedDisplay) !== false;
                    return copied
                        ? {ok: true, message: `Copied ${conv.formattedDisplay} to clipboard`, keepOpen: true}
                        : {ok: false, message: 'Failed to copy unit conversion to clipboard', keepOpen: true};
                },
            }];
        },
    });

    // 3. Open Windows Switcher
    registry.register({
        id: 'windows',
        category: COMMAND_CATEGORIES.WINDOWS,
        priority: 120,
        isEnabled: () => settings.get_boolean('enable-windows'),
        query: parsed => {
            const windows = appWindowService.getOpenWindows();
            const items = [];
            for (const win of windows) {
                const score = scoreCandidateFields(parsed.term, {
                    title: win.title,
                    subtitle: win.appName,
                    keywords: [`workspace ${win.workspaceIndex}`],
                });
                if (score === null)
                    continue;
                items.push({
                    id: `win:${win.id}`,
                    category: COMMAND_CATEGORIES.WINDOWS,
                    title: win.title,
                    subtitle: `${win.appName} · Workspace ${win.workspaceIndex}`,
                    iconName: 'focus-windows-symbolic',
                    app: win.app,
                    appId: win.app?.get_id?.() ?? null,
                    badge: 'Window',
                    score: parsed.term ? score : 220,
                    execute: () => {
                        const activated = appWindowService.activateWindow(win.window) !== false;
                        return activated
                            ? {ok: true, message: '', keepOpen: false}
                            : {ok: false, message: `Failed to switch to "${win.title}"`, keepOpen: true};
                    },
                });
            }
            return items;
        },
    });

    // 4. Installed Applications Launcher
    registry.register({
        id: 'apps',
        category: COMMAND_CATEGORIES.APPS,
        priority: 80,
        isEnabled: () => settings.get_boolean('enable-apps'),
        query: async parsed => {
            const apps = await appWindowService.getInstalledApps();
            const items = [];
            for (const entry of apps) {
                const score = scoreCandidateFields(parsed.term, {
                    title: entry.name,
                    subtitle: entry.description,
                    keywords: entry.keywords,
                });
                if (score === null)
                    continue;
                items.push({
                    id: `app:${entry.id}`,
                    category: COMMAND_CATEGORIES.APPS,
                    title: entry.name,
                    subtitle: entry.description || 'Launch application',
                    iconName: 'application-x-executable-symbolic',
                    app: entry.app,
                    appId: entry.id,
                    badge: 'App',
                    score: parsed.term ? score : 120,
                    execute: () => {
                        const launched = appWindowService.launchApp(entry.app) !== false;
                        return launched
                            ? {ok: true, message: '', keepOpen: false}
                            : {ok: false, message: `Failed to launch "${entry.name}"`, keepOpen: true};
                    },
                });
            }
            return items;
        },
    });

    // 5. System Actions (Lock Screen, Suspend, Theme Toggle)
    registry.register({
        id: 'system',
        category: COMMAND_CATEGORIES.SYSTEM,
        priority: 100,
        isEnabled: () => settings.get_boolean('enable-system-actions'),
        query: parsed => {
            const actions = systemActionsService.getSystemActions();
            const items = [];
            for (const act of actions) {
                const score = scoreCandidateFields(parsed.term, {
                    title: act.title,
                    subtitle: act.subtitle,
                    keywords: act.keywords,
                });
                if (score === null)
                    continue;
                items.push({
                    id: act.id,
                    category: COMMAND_CATEGORIES.SYSTEM,
                    title: act.title,
                    subtitle: act.subtitle,
                    iconName: act.iconName,
                    badge: 'System',
                    score: parsed.term ? score : 150,
                    execute: async () => {
                        const res = await act.run();
                        if (act.id === 'system:toggle-theme') {
                            if (res && typeof res === 'object' && res.ok) {
                                const targetLabel = res.nextMode === 'light' ? 'Light' : 'Dark';
                                return {
                                    ok: true,
                                    message: `Switched Nomon theme to ${targetLabel}`,
                                    keepOpen: true,
                                };
                            }
                            return {
                                ok: false,
                                message: 'Failed to switch Nomon theme',
                                keepOpen: true,
                            };
                        }
                        const ok = (res && typeof res === 'object' && typeof res.ok === 'boolean')
                            ? res.ok
                            : res !== false;
                        if (!ok) {
                            return {
                                ok: false,
                                message: `Failed to run "${act.title}"`,
                                keepOpen: true,
                            };
                        }
                        return {ok: true, message: '', keepOpen: false};
                    },
                });
            }
            return items;
        },
    });

    // 6. Optional Nomon Focus Companion Provider
    registry.register({
        id: 'focus',
        category: COMMAND_CATEGORIES.FOCUS,
        priority: 95,
        isEnabled: () => companions.isFocusAvailable(),
        query: parsed => {
            const results = [];
            const term = parsed.term;

            // Dynamic duration syntax: e.g. "f: 45 Deep Work" or "focus 30"
            const durMatch = /^(?:focus\s+)?(\d{1,3})(?:m|min)?(?:\s+(.*))?$/i.exec(term);
            if (durMatch) {
                const mins = Math.min(Math.max(Number(durMatch[1]), 1), 180);
                const tag = (durMatch[2] ?? '').trim();
                results.push({
                    id: `focus:start:${mins}:${tag}`,
                    category: COMMAND_CATEGORIES.FOCUS,
                    title: tag ? `Start ${mins}m Focus (${tag})` : `Start ${mins}m Focus Session`,
                    subtitle: 'Nomon Focus · Start custom duration timer',
                    iconName: 'alarm-symbolic',
                    badge: 'Focus',
                    score: 960,
                    execute: async () => {
                        const ok = (await companions.focusStartWithDuration(mins, tag)) !== false;
                        return ok
                            ? {
                                ok: true,
                                message: tag ? `Started ${mins}m Focus (${tag})` : `Started ${mins}m Focus session`,
                                keepOpen: true,
                            }
                            : {ok: false, message: 'Failed to start Nomon Focus session', keepOpen: true};
                    },
                });
            }

            const commands = [
                {
                    id: 'focus:start',
                    title: 'Focus: Start Session',
                    subtitle: 'Start a new Pomodoro session in Nomon Focus',
                    iconName: 'media-playback-start-symbolic',
                    keywords: ['focus', 'pomodoro', 'start', 'timer'],
                    execute: async () => {
                        const ok = (await companions.focusStart('')) !== false;
                        return ok
                            ? {ok: true, message: 'Started Nomon Focus session', keepOpen: true}
                            : {ok: false, message: 'Failed to start Nomon Focus session', keepOpen: true};
                    },
                },
                {
                    id: 'focus:toggle',
                    title: 'Focus: Pause / Resume',
                    subtitle: 'Toggle the active Nomon Focus timer',
                    iconName: 'media-playback-pause-symbolic',
                    keywords: ['focus', 'pause', 'resume', 'toggle', 'timer'],
                    execute: async () => {
                        const ok = (await companions.focusToggle()) !== false;
                        return ok
                            ? {ok: true, message: 'Toggled Nomon Focus timer', keepOpen: true}
                            : {ok: false, message: 'Failed to toggle Nomon Focus timer', keepOpen: true};
                    },
                },
                {
                    id: 'focus:stop',
                    title: 'Focus: Stop Session',
                    subtitle: 'Stop and reset the current Nomon Focus session',
                    iconName: 'media-playback-stop-symbolic',
                    keywords: ['focus', 'stop', 'reset', 'timer'],
                    execute: async () => {
                        const ok = (await companions.focusStop()) !== false;
                        return ok
                            ? {ok: true, message: 'Stopped Nomon Focus session', keepOpen: true}
                            : {ok: false, message: 'Failed to stop Nomon Focus session', keepOpen: true};
                    },
                },
                {
                    id: 'focus:skip',
                    title: 'Focus: Skip Phase',
                    subtitle: 'Skip to the next break or focus phase',
                    iconName: 'media-skip-forward-symbolic',
                    keywords: ['focus', 'skip', 'next', 'break'],
                    execute: async () => {
                        const ok = (await companions.focusSkip()) !== false;
                        return ok
                            ? {ok: true, message: 'Skipped Nomon Focus phase', keepOpen: true}
                            : {ok: false, message: 'Failed to skip Nomon Focus phase', keepOpen: true};
                    },
                },
            ];

            for (const cmd of commands) {
                const score = scoreCandidateFields(term, {
                    title: cmd.title,
                    subtitle: cmd.subtitle,
                    keywords: cmd.keywords,
                });
                if (score === null)
                    continue;
                results.push({
                    ...cmd,
                    category: COMMAND_CATEGORIES.FOCUS,
                    badge: 'Focus',
                    score: term ? score : 130,
                });
            }

            return results;
        },
    });

    // 7. Optional Nomon Shelf Companion Provider
    registry.register({
        id: 'shelf',
        category: COMMAND_CATEGORIES.SHELF,
        priority: 90,
        isEnabled: () => companions.isShelfAvailable(),
        query: async parsed => {
            const term = parsed.term;
            const items = [];

            const stageScore = scoreCandidateFields(term, {
                title: 'Shelf: Stage Clipboard',
                subtitle: 'Add the current clipboard content to Nomon Shelf',
                keywords: ['shelf', 'stage', 'clipboard', 'add', 'drop'],
            });
            if (stageScore !== null) {
                items.push({
                    id: 'shelf:add-clipboard',
                    category: COMMAND_CATEGORIES.SHELF,
                    title: 'Shelf: Stage Clipboard',
                    subtitle: 'Add the current clipboard content to Nomon Shelf',
                    iconName: 'list-add-symbolic',
                    badge: 'Shelf',
                    score: term ? stageScore : 125,
                    execute: async () => {
                        const ok = (await companions.shelfAddFromClipboard(-1)) !== false;
                        return ok
                            ? {ok: true, message: 'Staged clipboard to Nomon Shelf', keepOpen: true}
                            : {ok: false, message: 'Failed to stage clipboard to Nomon Shelf', keepOpen: true};
                    },
                });
            }

            // Fetch staged items when shelf prefix is active or query is non-empty
            if (parsed.category === COMMAND_CATEGORIES.SHELF || term.length > 0) {
                const state = await companions.shelfGetState();
                const shelfItems = Array.isArray(state?.items) ? state.items : [];
                for (const entry of shelfItems) {
                    if (!entry?.id)
                        continue;
                    const label = entry.label || entry.preview || entry.kind || 'Staged Item';
                    const score = scoreCandidateFields(term, {
                        title: label,
                        subtitle: `Shelf · ${entry.kind ?? 'item'}`,
                        keywords: ['shelf', entry.kind ?? ''],
                    });
                    if (score === null)
                        continue;
                    items.push({
                        id: `shelf:item:${entry.id}`,
                        category: COMMAND_CATEGORIES.SHELF,
                        title: label,
                        subtitle: `Activate staged ${entry.kind ?? 'item'} from Nomon Shelf`,
                        iconName: 'folder-documents-symbolic',
                        badge: 'Shelf',
                        score: term ? score : 120,
                        execute: async () => {
                            const ok = (await companions.shelfActivateItem(entry.id)) !== false;
                            return ok
                                ? {ok: true, message: `Activated "${label}" from Nomon Shelf`, keepOpen: true}
                                : {ok: false, message: `Failed to activate "${label}" from Nomon Shelf`, keepOpen: true};
                        },
                    });
                }
            }

            return items;
        },
    });

    // 8. Optional Nomon Clip Companion Provider
    registry.register({
        id: 'clip',
        category: COMMAND_CATEGORIES.CLIP,
        priority: 85,
        isEnabled: () => companions.isClipAvailable(),
        query: async (parsed, {limit}) => {
            if (parsed.category !== COMMAND_CATEGORIES.CLIP && !parsed.term)
                return [];
            const entries = await companions.clipSearchHistory(parsed.term, limit);
            return entries.map((entry, idx) => {
                const preview = entry.preview || `[${entry.kind || 'clipboard'}]`;
                const matchScore = parsed.term
                    ? (scoreCandidateFields(parsed.term, {title: preview, keywords: ['clip', entry.kind || '']}) ?? 200)
                    : (200 - idx * 5);
                return {
                    id: `clip:${entry.id}`,
                    category: COMMAND_CATEGORIES.CLIP,
                    title: preview,
                    subtitle: `${entry.pinned ? 'Pinned · ' : ''}${entry.kind || 'text'} — Restore to clipboard`,
                    iconName: 'edit-paste-symbolic',
                    badge: 'Clip',
                    score: matchScore,
                    execute: async () => {
                        const ok = (await companions.clipActivateEntry(entry.id)) !== false;
                        return ok
                            ? {ok: true, message: 'Restored entry to clipboard', keepOpen: true}
                            : {ok: false, message: 'Failed to restore clipboard entry', keepOpen: true};
                    },
                };
            });
        },
    });

    // 9. Optional Nomon File Companion Provider
    registry.register({
        id: 'file',
        category: COMMAND_CATEGORIES.FILE,
        priority: 85,
        isEnabled: () => companions.isFileAvailable(),
        query: parsed => {
            const uri = normalizeFileUri(parsed.term);
            if (!uri)
                return [];
            return [{
                id: `file:open:${uri}`,
                category: COMMAND_CATEGORIES.FILE,
                title: 'Open in Nomon File',
                subtitle: parsed.term,
                iconName: 'folder-open-symbolic',
                badge: 'File',
                score: 980,
                execute: async () => {
                    const ok = (await companions.fileOpenForUris([uri])) !== false;
                    return ok
                        ? {ok: true, message: '', keepOpen: false}
                        : {ok: false, message: 'Failed to open path in Nomon File', keepOpen: true};
                },
            }];
        },
    });

    return registry;
}
