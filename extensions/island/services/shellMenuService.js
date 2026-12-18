/**
 * services/shellMenuService.js
 *
 * Single responsibility: open GNOME Shell's built-in Quick Settings, Calendar/
 * Notifications menu, Activities Overview, and Screenshot UI; re-anchor popups
 * cleanly beneath Nomon Island when the top panel is hidden; and apply the
 * optional scoped obsidian theme class to Quick Settings & Calendar popups.
 */

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const OPEN_DELAY_MS = 50;
const THEMED_MENU_CLASS = 'nomon-island-themed-menu';

export class ShellMenuService {
    constructor(tracker, settings, {isPanelHidden}) {
        this._tracker = tracker;
        this._settings = settings;
        this._isPanelHidden = isPanelHidden;
        this._reanchoredMenus = new Map();
        this._pendingOpenTimer = 0;

        this._tracker.addCleanup(() => {
            if (this._pendingOpenTimer) {
                this._tracker.removeSource(this._pendingOpenTimer);
                this._pendingOpenTimer = 0;
            }
            this._restoreAllAnchors();
            this._setMenuThemeClass(false);
        });

        this.syncMenuTheme();
    }

    syncMenuTheme() {
        const enabled = this._settings.get_boolean('theme-shell-menus');
        this._setMenuThemeClass(enabled);
    }

    _setMenuThemeClass(enabled) {
        const menus = [
            Main.panel.statusArea.quickSettings?.menu,
            Main.panel.statusArea.dateMenu?.menu,
        ];
        for (const menu of menus) {
            if (!menu?.actor)
                continue;
            if (enabled)
                menu.actor.add_style_class_name(THEMED_MENU_CLASS);
            else
                menu.actor.remove_style_class_name(THEMED_MENU_CLASS);
        }
    }

    toggleOverview() {
        Main.overview.toggle();
    }

    openScreenshot() {
        Main.screenshotUI?.open?.();
    }

    toggleCalendar(anchorActor) {
        this._toggleMenu(Main.panel.statusArea.dateMenu?.menu, anchorActor);
    }

    toggleQuickSettings(anchorActor) {
        this._toggleMenu(Main.panel.statusArea.quickSettings?.menu, anchorActor);
    }

    _toggleMenu(menu, anchorActor) {
        if (!menu)
            return;

        if (this._pendingOpenTimer) {
            this._tracker.removeSource(this._pendingOpenTimer);
            this._pendingOpenTimer = 0;
        }

        const dateMenu = Main.panel.statusArea.dateMenu?.menu;
        const quickMenu = Main.panel.statusArea.quickSettings?.menu;
        for (const other of [dateMenu, quickMenu]) {
            if (other && other !== menu && other.isOpen)
                other.close(BoxPointer.PopupAnimation.NONE);
        }

        if (menu.isOpen) {
            menu.close(BoxPointer.PopupAnimation.FULL);
            return;
        }

        this._pendingOpenTimer = this._tracker.timeout(OPEN_DELAY_MS, () => {
            this._pendingOpenTimer = 0;
            if (this._isPanelHidden?.() && anchorActor)
                this._anchorMenuTo(menu, anchorActor);

            menu.open(BoxPointer.PopupAnimation.FULL);

            if (this._isPanelHidden?.() && anchorActor && menu._boxPointer)
                menu._boxPointer.setPosition(anchorActor, 0.5);

            return false;
        });
    }

    _anchorMenuTo(menu, anchorActor) {
        if (!this._reanchoredMenus.has(menu)) {
            const originalSourceActor = menu.sourceActor;
            const signalId = menu.connect('open-state-changed', (_m, isOpen) => {
                if (!isOpen)
                    this._restoreAnchor(menu);
            });
            this._reanchoredMenus.set(menu, {originalSourceActor, signalId});
        }

        menu.sourceActor = anchorActor;
        if (menu._boxPointer)
            menu._boxPointer.setPosition(anchorActor, 0.5);
    }

    _restoreAnchor(menu) {
        const saved = this._reanchoredMenus.get(menu);
        if (!saved)
            return;

        this._reanchoredMenus.delete(menu);
        try {
            menu.disconnect(saved.signalId);
        } catch {
            // Menu already destroyed
        }
        menu.sourceActor = saved.originalSourceActor;
    }

    _restoreAllAnchors() {
        for (const menu of Array.from(this._reanchoredMenus.keys()))
            this._restoreAnchor(menu);
    }
}
