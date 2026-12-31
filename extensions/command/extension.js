/**
 * extensions/command/extension.js
 *
 * Thin composition root for Nomon Command (`command@nomon.local`).
 * Wires pure `logic/` modules, async `services/`, and modal `ui/` using
 * `ResourceTracker` so `disable()` leaves zero leaked signals, timers,
 * actors, keybindings, or D-Bus proxies/cancellables.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {ResourceTracker} from './lib/shared/lifecycle.js';
import {ShellThemeService} from './lib/shared/shellThemeService.js';
import {evaluateExpression} from './logic/calculatorLogic.js';
import {
    COMMAND_CATEGORIES,
    scoreCandidateFields,
} from './logic/commandQueryLogic.js';
import {ProviderRegistry} from './logic/providerRegistryLogic.js';
import {parseAndConvertUnits} from './logic/unitConverterLogic.js';
import {AppWindowService} from './services/appWindowService.js';
import {CommandDbusService} from './services/commandDbusService.js';
import {CommandKeybindingService} from './services/commandKeybindingService.js';
import {
    CompanionBridgeService,
    normalizeLocalFileUri,
} from './services/companionBridgeService.js';
import {SystemActionsService} from './services/systemActionsService.js';
import {CommandController} from './ui/commandController.js';

export default class NomonCommandExtension extends Extension {
    enable() {
        this._tracker = new ResourceTracker();
        this._settings = this.getSettings();
        new ShellThemeService(this._tracker, 'command');

        const appWindowService = new AppWindowService(this._tracker);
        const systemActionsService = new SystemActionsService(this._tracker);
        const companions = new CompanionBridgeService(this._tracker, this._settings, {
            extensionManager: Main.extensionManager,
        });

        const registry = this._createProviderRegistry({
            appWindowService,
            systemActionsService,
            companions,
        });

        const controller = new CommandController(this._tracker, {
            onQuery: rawQuery => registry.query(rawQuery, {
                maxResults: this._settings.get_int('max-results'),
            }),
            onExecute: async item => {
                if (typeof item.execute === 'function')
                    await item.execute();
                else if (typeof item.copyText === 'string' && item.copyText)
                    appWindowService.copyText(item.copyText);
            },
            getAppearance: () => ({
                showCategoryHints: this._settings.get_boolean('show-category-hints'),
                compactMode: this._settings.get_boolean('compact-mode'),
            }),
        });
        this._controller = controller;

        for (const key of ['show-category-hints', 'compact-mode']) {
            this._tracker.connect(this._settings, `changed::${key}`, () => {
                this._controller?.applyAppearance();
            });
        }

        new CommandKeybindingService(this._tracker, this._settings, {
            onToggle: () => controller.toggle(),
        });

        new CommandDbusService(this._tracker, {
            onToggle: () => controller.toggle(),
            onOpen: () => controller.open(),
            onClose: () => controller.close(),
        });
    }

    _createProviderRegistry({appWindowService, systemActionsService, companions}) {
        const registry = new ProviderRegistry();

        // 1. Inline Calculator
        registry.register({
            id: 'calculator',
            category: COMMAND_CATEGORIES.CALCULATOR,
            priority: 400,
            isEnabled: () => this._settings.get_boolean('enable-calculator'),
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
                        appWindowService.copyText(evalRes.formatted);
                    },
                }];
            },
        });

        // 2. Offline Universal Unit Converter
        registry.register({
            id: 'units',
            category: COMMAND_CATEGORIES.UNITS,
            priority: 380,
            isEnabled: () => this._settings.get_boolean('enable-units'),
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
                        appWindowService.copyText(conv.formattedDisplay);
                    },
                }];
            },
        });

        // 3. Open Windows Switcher
        registry.register({
            id: 'windows',
            category: COMMAND_CATEGORIES.WINDOWS,
            priority: 120,
            isEnabled: () => this._settings.get_boolean('enable-windows'),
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
                        badge: 'Window',
                        score: parsed.term ? score : 220,
                        execute: () => {
                            appWindowService.activateWindow(win.window);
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
            isEnabled: () => this._settings.get_boolean('enable-apps'),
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
                        badge: 'App',
                        score: parsed.term ? score : 120,
                        execute: () => {
                            appWindowService.launchApp(entry.app);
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
            isEnabled: () => this._settings.get_boolean('enable-system-actions'),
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
                        execute: () => act.run(),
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
                        execute: () => companions.focusStartWithDuration(mins, tag),
                    });
                }

                const commands = [
                    {
                        id: 'focus:start',
                        title: 'Focus: Start Session',
                        subtitle: 'Start a new Pomodoro session in Nomon Focus',
                        iconName: 'media-playback-start-symbolic',
                        keywords: ['focus', 'pomodoro', 'start', 'timer'],
                        execute: () => companions.focusStart(''),
                    },
                    {
                        id: 'focus:toggle',
                        title: 'Focus: Pause / Resume',
                        subtitle: 'Toggle the active Nomon Focus timer',
                        iconName: 'media-playback-pause-symbolic',
                        keywords: ['focus', 'pause', 'resume', 'toggle', 'timer'],
                        execute: () => companions.focusToggle(),
                    },
                    {
                        id: 'focus:stop',
                        title: 'Focus: Stop Session',
                        subtitle: 'Stop and reset the current Nomon Focus session',
                        iconName: 'media-playback-stop-symbolic',
                        keywords: ['focus', 'stop', 'reset', 'timer'],
                        execute: () => companions.focusStop(),
                    },
                    {
                        id: 'focus:skip',
                        title: 'Focus: Skip Phase',
                        subtitle: 'Skip to the next break or focus phase',
                        iconName: 'media-skip-forward-symbolic',
                        keywords: ['focus', 'skip', 'next', 'break'],
                        execute: () => companions.focusSkip(),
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
                        execute: () => companions.shelfAddFromClipboard(-1),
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
                            execute: () => companions.shelfActivateItem(entry.id),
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
                        execute: () => companions.clipActivateEntry(entry.id),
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
                const uri = normalizeLocalFileUri(parsed.term);
                if (!uri)
                    return [];
                return [{
                    id: `file:open:${uri}`,
                    category: COMMAND_CATEGORIES.FILE,
                    title: `Open in Nomon File`,
                    subtitle: parsed.term,
                    iconName: 'folder-open-symbolic',
                    badge: 'File',
                    score: 980,
                    execute: () => companions.fileOpenForUris([uri]),
                }];
            },
        });

        return registry;
    }

    disable() {
        this._controller?.close();
        this._controller = null;
        this._tracker?.dispose();
        this._tracker = null;
        this._settings = null;
    }
}
