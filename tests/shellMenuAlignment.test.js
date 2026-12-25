/**
 * tests/shellMenuAlignment.test.js
 *
 * Unit and contract tests for Nomon Island Quick Settings & Calendar popup
 * centering, post-open alignment re-application (GNOME Shell 50/51
 * QuickSettingsMenu arrowAlignment = 0), panel-visible + panel-hidden parity,
 * and deferred close-animation anchor restoration.
 */

import {
    assert,
    assertEqual,
    describe,
    test,
} from './harness.js';
import {readTextFile} from '../shared/async.js';
import {
    shouldAnchorNativeShellMenu,
    shouldAnchorShellMenu,
    shouldRepositionAnchoredMenuAfterOpen,
    shouldRestoreMenuAnchor,
} from '../extensions/island/logic/fullscreenPolicy.js';

/**
 * Mirrors GNOME Shell's BoxPointer._reposition horizontal calculation for
 * St.Side.TOP to verify exact horizontal centering under the Island capsule.
 */
function computeBoxPointerX({
    anchorX,
    anchorWidth,
    menuWidth,
    sourceAlignment,
    arrowAlignment,
    margin = 98,
    workareaX = 0,
    workareaWidth = 1920,
    padding = 4,
}) {
    const sourceCenterX = anchorX + anchorWidth * sourceAlignment;
    const halfMargin = margin / 2;
    let resX = sourceCenterX - (halfMargin + (menuWidth - margin) * arrowAlignment);
    resX = Math.max(resX, workareaX + padding);
    resX = Math.min(resX, workareaX + workareaWidth - (padding + menuWidth));
    return resX;
}

describe('ShellMenuService Quick Settings & Calendar Centering', () => {
    test('shouldAnchorShellMenu() anchors whenever a live Island anchor actor exists regardless of panel visibility', () => {
        assertEqual(shouldAnchorShellMenu({hasAnchorActor: true, anchorDisposed: false}), true);
        assertEqual(shouldAnchorShellMenu({hasAnchorActor: true, anchorDisposed: true}), false);
        assertEqual(shouldAnchorShellMenu({hasAnchorActor: false, anchorDisposed: false}), false);
        assertEqual(shouldAnchorShellMenu({}), false);
    });

    test('shouldRepositionAnchoredMenuAfterOpen() requires post-open re-centering whenever an anchored menu opens', () => {
        assertEqual(shouldRepositionAnchoredMenuAfterOpen({shouldAnchor: true, isOpen: true}), true);
        assertEqual(shouldRepositionAnchoredMenuAfterOpen({shouldAnchor: true, isOpen: false}), false);
        assertEqual(shouldRepositionAnchoredMenuAfterOpen({shouldAnchor: false, isOpen: true}), false);
        assertEqual(shouldRepositionAnchoredMenuAfterOpen({shouldAnchor: false, isOpen: false}), false);
        assertEqual(shouldRepositionAnchoredMenuAfterOpen({}), false);
    });

    test('QuickSettingsMenu (default arrowAlignment = 0) centers under Island capsule only when re-positioned after open()', () => {
        const monitorWidth = 1920;
        const islandWidth = 160;
        const islandX = (monitorWidth - islandWidth) / 2; // 880, center = 960
        const quickSettingsWidth = 400;

        // Simulate GNOME Shell QuickSettingsMenu + BoxPointer lifecycle
        const defaultPanelButton = {name: 'panel-quickSettings', x: 1820, width: 88};
        const islandAnchor = {name: 'nomon-island-anchor', x: islandX, width: islandWidth};

        const boxPointer = {
            sourceActor: defaultPanelButton,
            sourceAlignment: 0.5,
            arrowAlignment: 0,
            visible: false,
            setSourceAlignment(a) {
                this.sourceAlignment = a;
                this.setPosition(this.sourceActor, this.arrowAlignment);
            },
            setPosition(actor, alignment) {
                this.sourceActor = actor;
                this.arrowAlignment = alignment;
            },
        };

        const quickSettingsMenu = {
            sourceActor: defaultPanelButton,
            defaultArrowAlignment: 0, // QuickSettingsMenu calls super(sourceActor, 0, St.Side.TOP)
            isOpen: false,
            setSourceAlignment(a) {
                boxPointer.setSourceAlignment(a);
            },
            open() {
                this.isOpen = true;
                // PopupMenu.open() always resets boxPointer arrowAlignment to constructor default (0)
                boxPointer.setPosition(this.sourceActor, this.defaultArrowAlignment);
                boxPointer.visible = true;
            },
            close() {
                this.isOpen = false;
                // Close animation keeps boxPointer visible until menu-closed completes
            },
        };

        // 1. Pre-open anchor to Island
        const shouldAnchor = shouldAnchorShellMenu({hasAnchorActor: true, anchorDisposed: false});
        assertEqual(shouldAnchor, true);
        const savedOriginalSource = quickSettingsMenu.sourceActor;
        quickSettingsMenu.sourceActor = islandAnchor;
        quickSettingsMenu.setSourceAlignment(0.5);
        boxPointer.setPosition(islandAnchor, 0.5);

        // 2. menu.open() clobbers boxPointer.arrowAlignment back to 0 even though sourceActor is still islandAnchor
        quickSettingsMenu.open();
        assertEqual(quickSettingsMenu.sourceActor, islandAnchor);
        assertEqual(boxPointer.arrowAlignment, 0);

        const unfixedX = computeBoxPointerX({
            anchorX: boxPointer.sourceActor.x,
            anchorWidth: boxPointer.sourceActor.width,
            menuWidth: quickSettingsWidth,
            sourceAlignment: boxPointer.sourceAlignment,
            arrowAlignment: boxPointer.arrowAlignment,
        });
        // Without post-open repositioning, left edge starts near center (shifted far right)
        assert(unfixedX > 900, `Expected unfixed Quick Settings x (${unfixedX}) to be shifted right of center`);

        // 3. Post-open re-centering runs unconditionally when anchored and open
        assertEqual(
            shouldRepositionAnchoredMenuAfterOpen({shouldAnchor, isOpen: quickSettingsMenu.isOpen}),
            true
        );
        quickSettingsMenu.setSourceAlignment(0.5);
        boxPointer.setPosition(islandAnchor, 0.5);

        const centeredX = computeBoxPointerX({
            anchorX: boxPointer.sourceActor.x,
            anchorWidth: boxPointer.sourceActor.width,
            menuWidth: quickSettingsWidth,
            sourceAlignment: boxPointer.sourceAlignment,
            arrowAlignment: boxPointer.arrowAlignment,
        });
        const expectedCenteredX = (monitorWidth - quickSettingsWidth) / 2; // 760
        assertEqual(centeredX, expectedCenteredX);

        // 4. Closing defers restoration while close animation keeps BoxPointer visible
        quickSettingsMenu.close();
        assertEqual(
            shouldRestoreMenuAnchor({
                event: 'open-state-changed',
                isOpen: quickSettingsMenu.isOpen,
                boxPointerVisible: boxPointer.visible,
            }),
            false
        );
        assertEqual(boxPointer.sourceActor, islandAnchor);

        // 5. After animation completes (menu-closed + hidden), original panel sourceActor is restored
        boxPointer.visible = false;
        assertEqual(
            shouldRestoreMenuAnchor({
                event: 'menu-closed',
                isOpen: quickSettingsMenu.isOpen,
                boxPointerVisible: boxPointer.visible,
            }),
            true
        );
        quickSettingsMenu.sourceActor = savedOriginalSource;
        quickSettingsMenu.setSourceAlignment(0.5);
        boxPointer.setPosition(savedOriginalSource, 0.5);
        assertEqual(quickSettingsMenu.sourceActor, defaultPanelButton);
        assertEqual(boxPointer.sourceActor, defaultPanelButton);

        // 6. Re-opening from GNOME's native top panel restores native right-side positioning
        quickSettingsMenu.open();
        assertEqual(boxPointer.sourceActor, defaultPanelButton);
        assertEqual(boxPointer.arrowAlignment, 0);
    });

    test('shellMenuService.js anchors regardless of panel visibility and always repositions after menu.open()', async () => {
        const [menuSrc, extSrc] = await Promise.all([
            readTextFile('extensions/island/services/shellMenuService.js'),
            readTextFile('extensions/island/extension.js'),
        ]);

        assert(
            menuSrc.includes('shouldAnchorShellMenu('),
            'ShellMenuService must decide anchoring via shouldAnchorShellMenu'
        );
        assert(
            !menuSrc.includes('this._isPanelHidden?.() && anchorActor'),
            'ShellMenuService must not skip Island anchoring when GNOME top panel is visible'
        );
        assert(
            menuSrc.includes('shouldRepositionAnchoredMenuAfterOpen('),
            'ShellMenuService must use shouldRepositionAnchoredMenuAfterOpen after menu.open()'
        );
        assert(
            !menuSrc.includes('else if (shouldAnchor && menu.sourceActor !== anchorActor)'),
            'ShellMenuService must not gate post-open repositioning on menu.sourceActor !== anchorActor'
        );
        assert(
            menuSrc.includes('!anchorActor || isObjectDisposed(anchorActor)'),
            'ShellMenuService._positionMenu must guard disposed anchorActor'
        );
        assert(
            menuSrc.includes('boxPointer && !isObjectDisposed(boxPointer)'),
            'ShellMenuService._positionMenu must guard disposed boxPointer'
        );
        assert(
            !extSrc.includes('new ShellMenuService(this._tracker, this._settings, {\n            isPanelHidden:'),
            'extension.js should not pass unused isPanelHidden to ShellMenuService'
        );
        assert(
            menuSrc.includes('shouldAnchorNativeShellMenu('),
            'ShellMenuService must use shouldAnchorNativeShellMenu for native open-state-changed handling'
        );
        assert(
            menuSrc.includes('_observeManagedMenus(') &&
            menuSrc.includes("this._tracker.connect(menu, 'open-state-changed'"),
            'ShellMenuService must observe open-state-changed on managed shell menus via ResourceTracker'
        );
        assert(
            menuSrc.includes('this._observedMenus.has(menu)') &&
            menuSrc.includes('this._observedMenus.clear()'),
            'ShellMenuService must deduplicate managed menu listeners and clear observed set on cleanup'
        );
        assert(
            menuSrc.includes('_schedulePostOpenReposition(') &&
            menuSrc.includes('saved.scope.timeout(0,'),
            'ShellMenuService must schedule a tracked zero-delay post-open reposition on the anchor scope for native opens'
        );
        assert(
            extSrc.includes('getAnchorActor: () => shell?.anchorActor ?? null'),
            'extension.js must pass live getAnchorActor callback to ShellMenuService'
        );
    });

    test('shouldAnchorNativeShellMenu() only anchors when opened natively with hide-top-panel = true and live unanchored menu', () => {
        assertEqual(shouldAnchorNativeShellMenu({
            isOpen: true,
            hideTopPanel: true,
            alreadyAnchored: false,
            hasAnchorActor: true,
            anchorDisposed: false,
        }), true);

        // Must NOT anchor when hide-top-panel = false (native top panel is visible)
        assertEqual(shouldAnchorNativeShellMenu({
            isOpen: true,
            hideTopPanel: false,
            alreadyAnchored: false,
            hasAnchorActor: true,
            anchorDisposed: false,
        }), false);

        // Must NOT re-anchor when already anchored by ShellMenuService
        assertEqual(shouldAnchorNativeShellMenu({
            isOpen: true,
            hideTopPanel: true,
            alreadyAnchored: true,
            hasAnchorActor: true,
            anchorDisposed: false,
        }), false);

        // Must NOT anchor when closing or when anchor actor is missing/disposed
        assertEqual(shouldAnchorNativeShellMenu({
            isOpen: false,
            hideTopPanel: true,
            alreadyAnchored: false,
            hasAnchorActor: true,
            anchorDisposed: false,
        }), false);
        assertEqual(shouldAnchorNativeShellMenu({
            isOpen: true,
            hideTopPanel: true,
            alreadyAnchored: false,
            hasAnchorActor: true,
            anchorDisposed: true,
        }), false);
        assertEqual(shouldAnchorNativeShellMenu({
            isOpen: true,
            hideTopPanel: true,
            alreadyAnchored: false,
            hasAnchorActor: false,
            anchorDisposed: false,
        }), false);
    });

    test('native Super+S / menu.toggle() centers Quick Settings under Island when hide-top-panel = true and restores cleanly on close', () => {
        const monitorWidth = 1920;
        const islandWidth = 160;
        const islandX = (monitorWidth - islandWidth) / 2; // 880, center = 960
        const quickSettingsWidth = 400;

        const hiddenPanelButton = {name: 'panel-quickSettings', x: 0, width: 0};
        const islandAnchor = {name: 'nomon-island-anchor', x: islandX, width: islandWidth};

        const boxPointer = {
            sourceActor: hiddenPanelButton,
            sourceAlignment: 0.5,
            arrowAlignment: 0,
            visible: false,
            setSourceAlignment(a) {
                this.sourceAlignment = a;
                this.setPosition(this.sourceActor, this.arrowAlignment);
            },
            setPosition(actor, alignment) {
                this.sourceActor = actor;
                this.arrowAlignment = alignment;
            },
        };

        const listeners = new Map();
        let nextId = 1;
        const quickSettingsMenu = {
            sourceActor: hiddenPanelButton,
            isOpen: false,
            connect(signal, cb) {
                const id = nextId++;
                listeners.set(id, {signal, cb});
                return id;
            },
            disconnect(id) {
                listeners.delete(id);
            },
            emit(signal, ...args) {
                for (const entry of Array.from(listeners.values())) {
                    if (entry.signal === signal)
                        entry.cb(this, ...args);
                }
            },
            setSourceAlignment(a) {
                boxPointer.setSourceAlignment(a);
            },
            toggle() {
                if (this.isOpen) {
                    this.isOpen = false;
                    this.emit('open-state-changed', false);
                } else {
                    this.isOpen = true;
                    // Native GNOME open uses hidden panel button with arrowAlignment = 0
                    boxPointer.setPosition(this.sourceActor, 0);
                    boxPointer.visible = true;
                    this.emit('open-state-changed', true);
                }
            },
        };

        let hideTopPanel = true;
        const reanchored = new Map();

        quickSettingsMenu.connect('open-state-changed', (menu, isOpen) => {
            if (shouldAnchorNativeShellMenu({
                isOpen,
                hideTopPanel,
                alreadyAnchored: reanchored.has(menu),
                hasAnchorActor: Boolean(islandAnchor),
                anchorDisposed: false,
            })) {
                const originalSourceActor = menu.sourceActor;
                reanchored.set(menu, {originalSourceActor});
                menu.sourceActor = islandAnchor;
                menu.setSourceAlignment(0.5);
                boxPointer.setPosition(islandAnchor, 0.5);
            } else if (reanchored.has(menu) && shouldRestoreMenuAnchor({
                event: 'open-state-changed',
                isOpen,
                boxPointerVisible: boxPointer.visible,
            })) {
                const saved = reanchored.get(menu);
                reanchored.delete(menu);
                menu.sourceActor = saved.originalSourceActor;
                menu.setSourceAlignment(0.5);
                boxPointer.setPosition(saved.originalSourceActor, 0.5);
            }
        });

        quickSettingsMenu.connect('menu-closed', menu => {
            if (reanchored.has(menu) && shouldRestoreMenuAnchor({
                event: 'menu-closed',
                isOpen: menu.isOpen,
                boxPointerVisible: boxPointer.visible,
            })) {
                const saved = reanchored.get(menu);
                reanchored.delete(menu);
                menu.sourceActor = saved.originalSourceActor;
                menu.setSourceAlignment(0.5);
                boxPointer.setPosition(saved.originalSourceActor, 0.5);
            }
        });

        // 1. Native Super+S while hide-top-panel = true -> centered beneath Island
        quickSettingsMenu.toggle();
        assertEqual(quickSettingsMenu.sourceActor, islandAnchor);
        assertEqual(boxPointer.sourceActor, islandAnchor);
        assertEqual(boxPointer.arrowAlignment, 0.5);
        const centeredX = computeBoxPointerX({
            anchorX: boxPointer.sourceActor.x,
            anchorWidth: boxPointer.sourceActor.width,
            menuWidth: quickSettingsWidth,
            sourceAlignment: boxPointer.sourceAlignment,
            arrowAlignment: boxPointer.arrowAlignment,
        });
        assertEqual(centeredX, (monitorWidth - quickSettingsWidth) / 2);

        // 2. Closing keeps Island anchor during close animation, restores on menu-closed
        quickSettingsMenu.toggle();
        assertEqual(quickSettingsMenu.sourceActor, islandAnchor);
        boxPointer.visible = false;
        quickSettingsMenu.emit('menu-closed');
        assertEqual(quickSettingsMenu.sourceActor, hiddenPanelButton);
        assertEqual(boxPointer.sourceActor, hiddenPanelButton);
        assertEqual(reanchored.size, 0);

        // 3. Native Super+S while hide-top-panel = false -> untouched native panel anchor
        hideTopPanel = false;
        quickSettingsMenu.toggle();
        assertEqual(quickSettingsMenu.sourceActor, hiddenPanelButton);
        assertEqual(boxPointer.sourceActor, hiddenPanelButton);
        assertEqual(boxPointer.arrowAlignment, 0);
        assertEqual(reanchored.size, 0);
    });

    test('native PopupMenu.open() clobbering arrowAlignment to 0 after open-state-changed(true) is restored by post-open timeout and cleans up on close/dispose', () => {
        const monitorWidth = 1920;
        const islandWidth = 160;
        const islandX = (monitorWidth - islandWidth) / 2; // 880, center = 960
        const quickSettingsWidth = 400;

        const hiddenPanelButton = {name: 'panel-quickSettings', x: 0, width: 0};
        const islandAnchor = {name: 'nomon-island-anchor', x: islandX, width: islandWidth};

        const createHarness = () => {
            const boxPointer = {
                sourceActor: hiddenPanelButton,
                sourceAlignment: 0.5,
                arrowAlignment: 0,
                visible: false,
                setPositionCalls: 0,
                setSourceAlignment(a) {
                    this.sourceAlignment = a;
                    this.setPosition(this.sourceActor, this.arrowAlignment);
                },
                setPosition(actor, alignment) {
                    this.sourceActor = actor;
                    this.arrowAlignment = alignment;
                    this.setPositionCalls++;
                },
            };

            const pendingTimeouts = new Map();
            let nextTimerId = 1;
            const createScope = () => {
                const ownedTimers = new Set();
                let scopeDisposed = false;
                return {
                    timeout(ms, cb) {
                        if (scopeDisposed)
                            return 0;
                        const id = nextTimerId++;
                        ownedTimers.add(id);
                        pendingTimeouts.set(id, {ms, cb, ownedTimers});
                        return id;
                    },
                    dispose() {
                        scopeDisposed = true;
                        for (const id of ownedTimers)
                            pendingTimeouts.delete(id);
                        ownedTimers.clear();
                    },
                };
            };

            const listeners = new Map();
            let nextSignalId = 1;
            const quickSettingsMenu = {
                sourceActor: hiddenPanelButton,
                isOpen: false,
                connect(signal, cb) {
                    const id = nextSignalId++;
                    listeners.set(id, {signal, cb});
                    return id;
                },
                emit(signal, ...args) {
                    for (const entry of Array.from(listeners.values())) {
                        if (entry.signal === signal)
                            entry.cb(this, ...args);
                    }
                },
                setSourceAlignment(a) {
                    boxPointer.setSourceAlignment(a);
                },
                open() {
                    // Matches GNOME Shell 51.2 PopupMenu.open():
                    // super.open() emits open-state-changed(true) BEFORE
                    // _boxPointer.setPosition(this.sourceActor, this._arrowAlignment) (0)
                    this.isOpen = true;
                    this.emit('open-state-changed', true);
                    boxPointer.setPosition(this.sourceActor, 0);
                    boxPointer.visible = true;
                },
                close() {
                    this.isOpen = false;
                    this.emit('open-state-changed', false);
                },
            };

            let disposed = false;
            const reanchored = new Map();

            const positionMenu = (menu, anchor, alignment = 0.5) => {
                menu.setSourceAlignment(alignment);
                boxPointer.setPosition(anchor, alignment);
            };

            const restoreAnchor = menu => {
                const saved = reanchored.get(menu);
                if (!saved)
                    return;
                reanchored.delete(menu);
                saved.scope.dispose();
                menu.sourceActor = saved.originalSourceActor;
                menu.setSourceAlignment(0.5);
                boxPointer.setPosition(saved.originalSourceActor, 0.5);
            };

            quickSettingsMenu.connect('open-state-changed', (menu, isOpen) => {
                if (disposed)
                    return;

                if (shouldAnchorNativeShellMenu({
                    isOpen,
                    hideTopPanel: true,
                    alreadyAnchored: reanchored.has(menu),
                    hasAnchorActor: Boolean(islandAnchor),
                    anchorDisposed: false,
                })) {
                    const scope = createScope();
                    reanchored.set(menu, {
                        originalSourceActor: menu.sourceActor,
                        scope,
                    });
                    menu.sourceActor = islandAnchor;
                    positionMenu(menu, islandAnchor, 0.5);

                    scope.timeout(0, () => {
                        if (disposed || !menu.isOpen || !reanchored.has(menu))
                            return false;
                        if (menu.sourceActor !== islandAnchor)
                            menu.sourceActor = islandAnchor;
                        positionMenu(menu, islandAnchor, 0.5);
                        return false;
                    });
                } else if (reanchored.has(menu) && shouldRestoreMenuAnchor({
                    event: 'open-state-changed',
                    isOpen,
                    boxPointerVisible: boxPointer.visible,
                })) {
                    restoreAnchor(menu);
                }
            });

            quickSettingsMenu.connect('menu-closed', menu => {
                if (reanchored.has(menu) && shouldRestoreMenuAnchor({
                    event: 'menu-closed',
                    isOpen: menu.isOpen,
                    boxPointerVisible: boxPointer.visible,
                }))
                    restoreAnchor(menu);
            });

            const flushTimeouts = () => {
                for (const [id, entry] of Array.from(pendingTimeouts.entries())) {
                    pendingTimeouts.delete(id);
                    entry.ownedTimers.delete(id);
                    entry.cb();
                }
            };

            const disposeService = () => {
                disposed = true;
                for (const menu of Array.from(reanchored.keys()))
                    restoreAnchor(menu);
            };

            return {
                boxPointer,
                quickSettingsMenu,
                pendingTimeouts,
                reanchored,
                flushTimeouts,
                disposeService,
            };
        };

        // Case 1: Native open clobbers arrowAlignment to 0 synchronously; scheduled 0ms timeout restores 0.5
        {
            const {boxPointer, quickSettingsMenu, pendingTimeouts, flushTimeouts} = createHarness();
            quickSettingsMenu.open();

            // Immediately after PopupMenu.open(), GNOME Shell overwrote arrowAlignment back to 0
            assertEqual(quickSettingsMenu.sourceActor, islandAnchor);
            assertEqual(boxPointer.sourceActor, islandAnchor);
            assertEqual(boxPointer.arrowAlignment, 0);
            assertEqual(pendingTimeouts.size, 1);
            const [scheduled] = Array.from(pendingTimeouts.values());
            assertEqual(scheduled.ms, 0);

            // Running the scheduled post-open callback restores 0.5 alignment and exact centering
            flushTimeouts();
            assertEqual(pendingTimeouts.size, 0);
            assertEqual(quickSettingsMenu.sourceActor, islandAnchor);
            assertEqual(boxPointer.sourceActor, islandAnchor);
            assertEqual(boxPointer.arrowAlignment, 0.5);
            const centeredX = computeBoxPointerX({
                anchorX: boxPointer.sourceActor.x,
                anchorWidth: boxPointer.sourceActor.width,
                menuWidth: quickSettingsWidth,
                sourceAlignment: boxPointer.sourceAlignment,
                arrowAlignment: boxPointer.arrowAlignment,
            });
            assertEqual(centeredX, (monitorWidth - quickSettingsWidth) / 2);
        }

        // Case 2: Menu closes (animation still visible -> !menu.isOpen) before timeout fires -> no-op
        {
            const {boxPointer, quickSettingsMenu, pendingTimeouts, flushTimeouts} = createHarness();
            quickSettingsMenu.open();
            quickSettingsMenu.close();
            const callsBeforeFlush = boxPointer.setPositionCalls;
            assertEqual(pendingTimeouts.size, 1);

            flushTimeouts();
            assertEqual(boxPointer.setPositionCalls, callsBeforeFlush);
            assertEqual(boxPointer.arrowAlignment, 0);
        }

        // Case 3: Menu finishes closing (menu-closed -> scope.dispose()) before timeout fires -> timer cancelled
        {
            const {boxPointer, quickSettingsMenu, pendingTimeouts, reanchored} = createHarness();
            quickSettingsMenu.open();
            assertEqual(pendingTimeouts.size, 1);

            quickSettingsMenu.close();
            boxPointer.visible = false;
            quickSettingsMenu.emit('menu-closed');
            assertEqual(pendingTimeouts.size, 0);
            assertEqual(reanchored.size, 0);
            assertEqual(quickSettingsMenu.sourceActor, hiddenPanelButton);
        }

        // Case 4: Service is disposed before timeout fires -> timer cancelled and anchor restored
        {
            const {boxPointer, quickSettingsMenu, pendingTimeouts, reanchored, disposeService, flushTimeouts} = createHarness();
            quickSettingsMenu.open();
            assertEqual(pendingTimeouts.size, 1);

            disposeService();
            assertEqual(pendingTimeouts.size, 0);
            assertEqual(reanchored.size, 0);
            assertEqual(quickSettingsMenu.sourceActor, hiddenPanelButton);
            assertEqual(boxPointer.sourceActor, hiddenPanelButton);

            const callsAfterDispose = boxPointer.setPositionCalls;
            flushTimeouts();
            assertEqual(boxPointer.setPositionCalls, callsAfterDispose);
        }
    });
});
