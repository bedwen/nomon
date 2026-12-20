/**
 * extensions/focus/services/focusHostMonitorService.js
 *
 * Single responsibility: observe whether Nomon Island (`island@nomon.local`)
 * is active via Main.extensionManager (event-driven, zero polling) and store
 * the latest host anchor rect reported over D-Bus without touching Island actors.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export const ISLAND_EXTENSION_UUID = 'island@nomon.local';

// Matches GNOME Shell's ExtensionState.ACTIVE (1).
const EXTENSION_STATE_ACTIVE = 1;

export class FocusHostMonitorService {
    constructor(tracker, onChange, {extensionManager = Main.extensionManager} = {}) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._extensionManager = extensionManager;
        this._anchor = null;
        this._islandActive = this._queryIslandActive();
        this._disposed = false;

        if (this._extensionManager && typeof this._extensionManager.connect === 'function') {
            this._tracker.connect(
                this._extensionManager,
                'extension-state-changed',
                (_manager, extension) => {
                    if (extension && extension.uuid !== ISLAND_EXTENSION_UUID)
                        return;
                    const nextActive = this._queryIslandActive();
                    if (nextActive === this._islandActive)
                        return;
                    this._islandActive = nextActive;
                    if (!nextActive)
                        this._anchor = null;
                    this._emit();
                }
            );
        }

        this._tracker.addCleanup(() => {
            this._disposed = true;
            this._onChange = null;
            this._extensionManager = null;
            this._anchor = null;
        });
    }

    _queryIslandActive() {
        try {
            const ext = this._extensionManager?.lookup?.(ISLAND_EXTENSION_UUID) ?? null;
            return Boolean(ext && ext.state === EXTENSION_STATE_ACTIVE);
        } catch {
            return false;
        }
    }

    setHostAnchor(anchor) {
        if (this._disposed || !anchor)
            return;
        this._anchor = {
            x: Math.round(anchor.x),
            y: Math.round(anchor.y),
            width: Math.round(anchor.width),
            height: Math.round(anchor.height),
            visible: Boolean(anchor.visible),
            expanded: Boolean(anchor.expanded),
        };
        if (!this._islandActive)
            this._islandActive = this._queryIslandActive();
        this._emit();
    }

    getState() {
        return {
            islandActive: this._islandActive,
            anchor: this._islandActive ? this._anchor : null,
        };
    }

    _emit() {
        if (this._disposed)
            return;
        this._onChange?.(this.getState());
    }
}
