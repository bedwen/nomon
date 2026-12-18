/**
 * services/shellMenuService.js
 *
 * Single responsibility: open GNOME Shell's built-in Quick Settings, Calendar/
 * Notifications menu, Activities Overview, and Screenshot UI; re-anchor popups
 * cleanly beneath Nomon Island when the top panel is hidden; and apply the
 * optional scoped obsidian theme class to Quick Settings & Calendar popups.
 */

import St from 'gi://St';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const OPEN_DELAY_MS = 50;
const THEMED_MENU_CLASS = 'nomon-island-themed-menu';

export class ShellMenuService {
    constructor(tracker, settings, {isPanelHidden}) {
        this._tracker = tracker;
        this._settings = settings;
        this._isPanelHidden = isPanelHidden;
        this._stSettings = St.Settings?.get?.() ?? null;
        this._reanchoredMenus = new Map();
        this._styledMenuActors = new Set();
        this._pendingOpenTimer = 0;
        this._disposed = false;

        if (this._stSettings) {
            this._tracker.connect(this._stSettings, 'notify::color-scheme', () => {
                this.syncMenuTheme();
            });
            this._tracker.connect(this._stSettings, 'notify::high-contrast', () => {
                this.syncMenuTheme();
            });
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            if (this._pendingOpenTimer) {
                this._tracker.removeSource(this._pendingOpenTimer);
                this._pendingOpenTimer = 0;
            }
            this._restoreAllAnchors({closeOpenMenus: true});
            this._setMenuThemeClass(false);
            this._stSettings = null;
            this._isPanelHidden = null;
            this._settings = null;
            this._tracker = null;
        });

        this.syncMenuTheme();
    }

    _shouldApplyDarkMenuTheme() {
        if (!this._settings?.get_boolean('theme-shell-menus'))
            return false;

        if (this._stSettings?.high_contrast)
            return false;

        const preferLight = St.SystemColorScheme?.PREFER_LIGHT;
        if (preferLight !== undefined && this._stSettings?.color_scheme === preferLight)
            return false;

        return true;
    }

    syncMenuTheme() {
        if (this._disposed || !this._settings)
            return;
        this._setMenuThemeClass(this._shouldApplyDarkMenuTheme());
    }

    _getStatusMenu(name) {
        return Main.panel?.statusArea?.[name]?.menu ?? null;
    }

    _setMenuThemeClass(enabled) {
        const menus = [
            this._getStatusMenu('quickSettings'),
            this._getStatusMenu('dateMenu'),
        ];

        if (enabled) {
            for (const menu of menus) {
                const actor = menu?.actor;
                if (!actor)
                    continue;
                actor.add_style_class_name(THEMED_MENU_CLASS);
                this._styledMenuActors.add(actor);
            }
            return;
        }

        const actorsToClean = new Set(this._styledMenuActors);
        for (const menu of menus) {
            if (menu?.actor)
                actorsToClean.add(menu.actor);
        }
        this._styledMenuActors.clear();

        for (const actor of actorsToClean) {
            try {
                actor.remove_style_class_name(THEMED_MENU_CLASS);
            } catch {
                // Actor already destroyed
            }
        }
    }

    toggleOverview() {
        Main.overview?.toggle?.();
    }

    openScreenshot() {
        Main.screenshotUI?.open?.();
    }

    toggleCalendar(anchorActor) {
        this._toggleMenu(this._getStatusMenu('dateMenu'), anchorActor);
    }

    toggleQuickSettings(anchorActor) {
        this._toggleMenu(this._getStatusMenu('quickSettings'), anchorActor);
    }

    _getBoxPointer(menu) {
        if (!menu)
            return null;
        if (typeof menu._boxPointer?.setPosition === 'function')
            return menu._boxPointer;
        if (typeof menu.actor?.setPosition === 'function')
            return menu.actor;
        return null;
    }

    _positionMenu(menu, anchorActor, alignment = 0.5) {
        if (!menu || !anchorActor)
            return;

        // Standard PopupMenu sets menu.actor = menu._boxPointer, whereas
        // QuickSettingsMenu wraps menu._boxPointer inside a 0x0 St.Widget actor.
        const boxPointer = this._getBoxPointer(menu);
        if (boxPointer)
            boxPointer.setPosition(anchorActor, alignment);
    }

    _toggleMenu(menu, anchorActor) {
        if (this._disposed || !menu)
            return;

        if (this._pendingOpenTimer) {
            this._tracker.removeSource(this._pendingOpenTimer);
            this._pendingOpenTimer = 0;
        }

        const dateMenu = this._getStatusMenu('dateMenu');
        const quickMenu = this._getStatusMenu('quickSettings');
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
            if (this._disposed)
                return false;

            const shouldAnchor = Boolean(this._isPanelHidden?.() && anchorActor);
            if (shouldAnchor)
                this._anchorMenuTo(menu, anchorActor);

            menu.open(BoxPointer.PopupAnimation.FULL);

            if (shouldAnchor) {
                if (!menu.isOpen)
                    this._restoreAnchor(menu);
                else
                    this._positionMenu(menu, anchorActor, 0.5);
            }

            return false;
        });
    }

    _anchorMenuTo(menu, anchorActor) {
        if (!this._reanchoredMenus.has(menu)) {
            const originalSourceActor = menu.sourceActor;
            const hasArrowAlignment = typeof menu._arrowAlignment === 'number';
            const originalArrowAlignment = hasArrowAlignment ? menu._arrowAlignment : 0.5;
            const signalId = menu.connect('open-state-changed', (_m, isOpen) => {
                if (!isOpen)
                    this._restoreAnchor(menu);
            });
            this._reanchoredMenus.set(menu, {
                originalSourceActor,
                hasArrowAlignment,
                originalArrowAlignment,
                signalId,
            });
        }

        menu.sourceActor = anchorActor;
        if (typeof menu._arrowAlignment === 'number')
            menu._arrowAlignment = 0.5;
        this._positionMenu(menu, anchorActor, 0.5);
    }

    _restoreAnchor(menu, {closeIfOpen = false} = {}) {
        const saved = this._reanchoredMenus.get(menu);
        if (!saved)
            return;

        this._reanchoredMenus.delete(menu);
        try {
            menu.disconnect(saved.signalId);
        } catch {
            // Menu already destroyed
        }
        if (closeIfOpen) {
            try {
                if (menu.isOpen)
                    menu.close(BoxPointer.PopupAnimation.NONE);
            } catch {
                // Menu already destroyed
            }
        }
        try {
            menu.sourceActor = saved.originalSourceActor;
            if (saved.hasArrowAlignment)
                menu._arrowAlignment = saved.originalArrowAlignment;
        } catch {
            // Menu already destroyed
        }
    }

    _restoreAllAnchors({closeOpenMenus = false} = {}) {
        for (const menu of Array.from(this._reanchoredMenus.keys()))
            this._restoreAnchor(menu, {closeIfOpen: closeOpenMenus});
    }
}
