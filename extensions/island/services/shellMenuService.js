/**
 * services/shellMenuService.js
 *
 * Single responsibility: open GNOME Shell's built-in Quick Settings, Calendar/
 * Notifications menu, Activities Overview, Screenshot UI, and Screen Lock;
 * re-anchor popups cleanly centered beneath Nomon Island whether the top panel
 * is hidden or visible; and apply the optional scoped obsidian theme class to
 * Quick Settings & Calendar popups.
 */

import St from 'gi://St';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {dbusCall} from '../lib/shared/async.js';
import {isObjectDisposed} from '../lib/shared/lifecycle.js';
import {
    shouldAnchorNativeShellMenu,
    shouldAnchorShellMenu,
    shouldRepositionAnchoredMenuAfterOpen,
    shouldRestoreMenuAnchor,
} from '../logic/fullscreenPolicy.js';

const OPEN_DELAY_MS = 50;
const THEMED_MENU_CLASS = 'nomon-island-themed-menu';
const ANCHORED_MENU_CLASS = 'nomon-island-anchored-menu';
const SCREENSAVER_BUS_NAME = 'org.gnome.ScreenSaver';
const SCREENSAVER_OBJECT_PATH = '/org/gnome/ScreenSaver';
const SCREENSAVER_INTERFACE = 'org.gnome.ScreenSaver';
const LOCK_TIMEOUT_MS = 3000;

export class ShellMenuService {
    constructor(tracker, settings, {onMenuOpenChanged = null, getAnchorActor = null} = {}) {
        this._tracker = tracker;
        this._settings = settings;
        this._onMenuOpenChanged = onMenuOpenChanged;
        this._getAnchorActor = getAnchorActor;
        this._stSettings = St.Settings?.get?.() ?? null;
        this._reanchoredMenus = new Map();
        this._menuCloseScopes = new Map();
        this._observedMenus = new Set();
        this._styledMenuActors = new Set();
        this._resolvedThemeState = null;
        this._lastReportedMenuOpen = false;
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
            this._unobserveAllMenuCloses();
            this._observedMenus.clear();
            this._setMenuThemeClass(false);
            this._stSettings = null;
            this._onMenuOpenChanged = null;
            this._getAnchorActor = null;
            this._settings = null;
            this._tracker = null;
        });

        this._observeManagedMenus();
        this.syncMenuTheme();
    }

    setThemeState(resolvedTheme) {
        this._resolvedThemeState = resolvedTheme ?? null;
        this.syncMenuTheme();
    }

    _shouldApplyDarkMenuTheme() {
        if (!this._settings?.get_boolean('theme-shell-menus'))
            return false;

        if (this._resolvedThemeState) {
            if (this._resolvedThemeState.highContrast)
                return false;
            return Boolean(this._resolvedThemeState.dark);
        }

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

    _observeManagedMenus() {
        if (this._disposed || !this._tracker)
            return;

        for (const name of ['quickSettings', 'dateMenu']) {
            const menu = this._getStatusMenu(name);
            if (!menu || this._observedMenus.has(menu))
                continue;

            this._observedMenus.add(menu);
            this._tracker.connect(menu, 'open-state-changed', (_m, isOpen) => {
                this._handleManagedMenuOpenState(menu, Boolean(isOpen));
            });
        }
    }

    _handleManagedMenuOpenState(menu, isOpen) {
        if (this._disposed)
            return;

        this._notifyMenuOpenState();

        const anchorActor = this._getAnchorActor?.() ?? null;
        const hideTopPanel = Boolean(this._settings?.get_boolean('hide-top-panel'));
        if (shouldAnchorNativeShellMenu({
            isOpen,
            hideTopPanel,
            alreadyAnchored: this._reanchoredMenus.has(menu),
            hasAnchorActor: Boolean(anchorActor),
            anchorDisposed: Boolean(anchorActor && isObjectDisposed(anchorActor)),
        })) {
            this._anchorMenuTo(menu, anchorActor);
            this._schedulePostOpenReposition(menu, anchorActor);
        }
    }

    _schedulePostOpenReposition(menu, anchorActor) {
        const saved = this._reanchoredMenus.get(menu);
        if (!saved?.scope || this._disposed)
            return;

        // PopupMenu.open() emits open-state-changed(true) during super.open()
        // before resetting its BoxPointer position with its default arrow
        // alignment (0 for QuickSettingsMenu). Re-apply 0.5 alignment on the
        // menu's anchor scope strictly after PopupMenu.open() returns.
        saved.scope.timeout(0, () => {
            if (
                this._disposed ||
                !menu.isOpen ||
                !this._reanchoredMenus.has(menu) ||
                !anchorActor ||
                isObjectDisposed(anchorActor)
            )
                return false;

            if (menu.sourceActor !== anchorActor)
                menu.sourceActor = anchorActor;
            this._positionMenu(menu, anchorActor, 0.5);
            return false;
        });
    }

    _getThemedActor(menu) {
        return this._getBoxPointer(menu) ?? menu?.actor ?? null;
    }

    _setMenuThemeClass(enabled) {
        const menus = [
            this._getStatusMenu('quickSettings'),
            this._getStatusMenu('dateMenu'),
        ];

        if (enabled) {
            for (const menu of menus) {
                const actor = this._getThemedActor(menu);
                if (actor && !isObjectDisposed(actor)) {
                    actor.add_style_class_name(THEMED_MENU_CLASS);
                    this._styledMenuActors.add(actor);
                }
                if (menu?.actor && menu.actor !== actor && !isObjectDisposed(menu.actor)) {
                    menu.actor.add_style_class_name(THEMED_MENU_CLASS);
                    this._styledMenuActors.add(menu.actor);
                }
            }
            return;
        }

        const actorsToClean = new Set(this._styledMenuActors);
        for (const menu of menus) {
            const themedActor = this._getThemedActor(menu);
            if (themedActor)
                actorsToClean.add(themedActor);
            if (menu?.actor)
                actorsToClean.add(menu.actor);
        }
        this._styledMenuActors.clear();

        for (const actor of actorsToClean) {
            if (isObjectDisposed(actor))
                continue;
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

    lockScreen() {
        if (this._disposed)
            return false;

        if (typeof Main.screenShield?.lock === 'function') {
            try {
                Main.screenShield.lock(true);
                return true;
            } catch {
                // Fall back to org.gnome.ScreenSaver D-Bus Lock below
            }
        }

        const cancellable = this._tracker?.createCancellable?.() ?? null;
        dbusCall(
            SCREENSAVER_BUS_NAME,
            SCREENSAVER_OBJECT_PATH,
            SCREENSAVER_INTERFACE,
            'Lock',
            {
                timeoutMs: LOCK_TIMEOUT_MS,
                cancellable,
            }
        ).catch(() => {
            // ScreenSaver D-Bus service unavailable or cancelled on disable
        });
        return true;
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

        // Standard PopupMenu exposes its BoxPointer directly via public menu.actor
        if (typeof menu.actor?.setPosition === 'function')
            return menu.actor;

        if (typeof menu.boxPointer?.setPosition === 'function')
            return menu.boxPointer;

        // QuickSettingsMenu wraps its BoxPointer inside a 0x0 St.Widget actor;
        // walk up from public menu.box via Clutter.Actor.get_parent() to locate
        // the BoxPointer without touching private internals.
        let parent = menu.box?.get_parent?.() ?? null;
        while (parent) {
            if (typeof parent.setPosition === 'function')
                return parent;
            if (parent === menu.actor)
                break;
            parent = parent.get_parent?.() ?? null;
        }

        const children = menu.actor?.get_children?.() ?? [];
        for (const child of children) {
            if (typeof child?.setPosition === 'function')
                return child;
        }

        return null;
    }

    _notifyMenuOpenState() {
        const anyOpen = Boolean(
            this._getStatusMenu('quickSettings')?.isOpen ||
            this._getStatusMenu('dateMenu')?.isOpen
        );
        if (this._lastReportedMenuOpen === anyOpen)
            return;

        this._lastReportedMenuOpen = anyOpen;
        this._onMenuOpenChanged?.(anyOpen);
    }

    _positionMenu(menu, anchorActor, alignment = 0.5) {
        if (!menu || !anchorActor || isObjectDisposed(anchorActor))
            return;

        if (typeof menu.setSourceAlignment === 'function')
            menu.setSourceAlignment(alignment);
        const boxPointer = this._getBoxPointer(menu);
        if (boxPointer && !isObjectDisposed(boxPointer)) {
            if (typeof menu.setSourceAlignment !== 'function')
                boxPointer.setSourceAlignment?.(alignment);
            boxPointer.setPosition(anchorActor, alignment);
        }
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
            this._notifyMenuOpenState();
            return;
        }

        this._pendingOpenTimer = this._tracker.timeout(OPEN_DELAY_MS, () => {
            this._pendingOpenTimer = 0;
            if (this._disposed)
                return false;

            const shouldAnchor = shouldAnchorShellMenu({
                hasAnchorActor: Boolean(anchorActor),
                anchorDisposed: Boolean(anchorActor && isObjectDisposed(anchorActor)),
            });
            if (shouldAnchor)
                this._anchorMenuTo(menu, anchorActor);

            this._observeMenuClose(menu);
            menu.open(BoxPointer.PopupAnimation.FULL);

            if (!menu.isOpen) {
                this._unobserveMenuClose(menu);
                if (shouldAnchor)
                    this._restoreAnchor(menu);
            } else if (shouldRepositionAnchoredMenuAfterOpen({
                shouldAnchor,
                isOpen: Boolean(menu.isOpen),
            })) {
                if (menu.sourceActor !== anchorActor)
                    menu.sourceActor = anchorActor;
                this._positionMenu(menu, anchorActor, 0.5);
            }
            this._notifyMenuOpenState();

            return false;
        });
    }

    _observeMenuClose(menu) {
        if (this._disposed || !menu || !this._tracker || this._menuCloseScopes.has(menu))
            return;

        const scope = this._tracker.createScope();
        this._menuCloseScopes.set(menu, scope);

        scope.connect(menu, 'open-state-changed', (_m, isOpen) => {
            this._notifyMenuOpenState();
            if (!isOpen)
                this._unobserveMenuClose(menu);
        });

        scope.connect(menu, 'menu-closed', () => {
            this._notifyMenuOpenState();
            if (!menu.isOpen)
                this._unobserveMenuClose(menu);
        });
    }

    _unobserveMenuClose(menu) {
        const scope = this._menuCloseScopes.get(menu);
        if (!scope)
            return;

        this._menuCloseScopes.delete(menu);
        scope.dispose();
    }

    _unobserveAllMenuCloses() {
        for (const menu of Array.from(this._menuCloseScopes.keys()))
            this._unobserveMenuClose(menu);
    }

    _isMenuBoxPointerVisible(menu) {
        const boxPointer = this._getBoxPointer(menu);
        if (boxPointer && typeof boxPointer.visible === 'boolean')
            return boxPointer.visible;
        return Boolean(menu?.actor?.visible);
    }

    _readSourceAlignment(menu, boxPointer) {
        for (const candidate of [
            boxPointer?.sourceAlignment,
            boxPointer?._sourceAlignment,
            menu?.sourceAlignment,
            menu?._sourceAlignment,
        ]) {
            if (Number.isFinite(candidate))
                return candidate;
        }
        return 0.5;
    }

    _anchorMenuTo(menu, anchorActor) {
        if (!this._reanchoredMenus.has(menu)) {
            const originalSourceActor = menu.sourceActor;
            const anchoredBoxPointer = this._getBoxPointer(menu);
            const originalSourceAlignment = this._readSourceAlignment(menu, anchoredBoxPointer);
            anchoredBoxPointer?.add_style_class_name?.(ANCHORED_MENU_CLASS);
            const scope = this._tracker.createScope();

            scope.connect(menu, 'open-state-changed', (_m, isOpen) => {
                this._notifyMenuOpenState();
                if (shouldRestoreMenuAnchor({
                    event: 'open-state-changed',
                    isOpen: Boolean(isOpen),
                    boxPointerVisible: this._isMenuBoxPointerVisible(menu),
                }))
                    this._restoreAnchor(menu);
            });

            scope.connect(menu, 'menu-closed', () => {
                this._notifyMenuOpenState();
                if (shouldRestoreMenuAnchor({
                    event: 'menu-closed',
                    isOpen: Boolean(menu.isOpen),
                    boxPointerVisible: this._isMenuBoxPointerVisible(menu),
                }))
                    this._restoreAnchor(menu);
            });

            if (anchoredBoxPointer) {
                scope.connect(anchoredBoxPointer, 'notify::visible', () => {
                    if (shouldRestoreMenuAnchor({
                        event: 'notify-visible',
                        isOpen: Boolean(menu.isOpen),
                        boxPointerVisible: Boolean(anchoredBoxPointer.visible),
                    }))
                        this._restoreAnchor(menu);
                });
            }

            this._reanchoredMenus.set(menu, {
                originalSourceActor,
                originalSourceAlignment,
                anchoredBoxPointer,
                scope,
            });
        }

        menu.sourceActor = anchorActor;
        this._positionMenu(menu, anchorActor, 0.5);
    }

    _restoreAnchor(menu, {closeIfOpen = false} = {}) {
        const saved = this._reanchoredMenus.get(menu);
        if (!saved)
            return;

        this._reanchoredMenus.delete(menu);
        saved.scope.dispose();

        if (closeIfOpen) {
            try {
                if (menu.isOpen)
                    menu.close(BoxPointer.PopupAnimation.NONE);
            } catch {
                // Menu already destroyed
            }
        }
        try {
            if (!isObjectDisposed(saved.anchoredBoxPointer))
                saved.anchoredBoxPointer?.remove_style_class_name?.(ANCHORED_MENU_CLASS);
            if (!isObjectDisposed(menu.actor)) {
                const sourceAlignment = Number.isFinite(saved.originalSourceAlignment)
                    ? saved.originalSourceAlignment
                    : 0.5;
                menu.sourceActor = saved.originalSourceActor;
                menu.setSourceAlignment?.(sourceAlignment);
                const boxPointer = this._getBoxPointer(menu);
                if (boxPointer && !isObjectDisposed(boxPointer)) {
                    boxPointer.remove_style_class_name?.(ANCHORED_MENU_CLASS);
                    boxPointer.setSourceAlignment?.(sourceAlignment);
                    if (saved.originalSourceActor && !isObjectDisposed(saved.originalSourceActor))
                        boxPointer.setPosition(saved.originalSourceActor, 0.5);
                }
            }
        } catch {
            // Menu already destroyed
        }
        this._notifyMenuOpenState();
    }

    _restoreAllAnchors({closeOpenMenus = false} = {}) {
        for (const menu of Array.from(this._reanchoredMenus.keys()))
            this._restoreAnchor(menu, {closeIfOpen: closeOpenMenus});
    }
}
