/**
 * extensions/file/ui/fileMenuController.js
 *
 * Thin UI orchestrator coordinating RadialMenuView, DropCapsuleView,
 * monitor work-area clamping, and modal grab lifecycle via narrow injected
 * callbacks. Zero `../services/` imports.
 */

import Clutter from 'gi://Clutter';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {buildMenuSlices} from '../logic/toolCapabilities.js';
import {extractUrisFromDropSource} from '../logic/uriParser.js';
import {DropCapsuleView} from './dropCapsuleView.js';
import {RadialMenuView} from './radialMenuView.js';

export class FileMenuController {
    /**
     * @param {import('../lib/shared/lifecycle.js').ResourceTracker} tracker
     * @param {object} deps
     * @param {() => Promise<string[]>} deps.readClipboardFiles
     * @param {(uris: string[]) => Promise<string[]>} deps.resolveUris
     * @param {() => Promise<Record<string, boolean>>} deps.detectTools
     * @param {() => {imageResizePreset: string, pdfCompressPreset: string}} deps.getPresets
     * @param {(action: object, filePaths: string[]) => Promise<void>} deps.executeAction
     */
    constructor(tracker, deps) {
        this._tracker = tracker;
        this._deps = deps;
        this._grab = null;
        this._stageCaptureId = 0;
        this._currentFiles = [];
        this._running = false;

        this._radialView = new RadialMenuView(tracker, {
            onSelectAction: action => this._handleSelectAction(action),
            onDismiss: () => this.close(),
        });

        this._dropCapsule = new DropCapsuleView(tracker, {
            onDrop: (source, x, y, actor) => {
                this.openFromDrop(source, x, y, actor).catch(() => {});
            },
        });

        this._tracker.addCleanup(() => this._releaseGrab());
    }

    get isOpen() {
        return this._radialView.isVisible;
    }

    _getWorkAreaAt(x, y) {
        let idx = Main.layoutManager.primaryIndex;
        try {
            const rect = new Mtk.Rectangle({
                x: Math.round(x),
                y: Math.round(y),
                width: 1,
                height: 1,
            });
            const found = global.display?.get_monitor_index_for_rect?.(rect);
            if (Number.isInteger(found) && found >= 0)
                idx = found;
        } catch {
            idx = Main.layoutManager.primaryIndex;
        }
        return Main.layoutManager.getWorkAreaForMonitor(idx);
    }

    _acquireGrab() {
        this._releaseGrab();
        try {
            this._grab = Main.pushModal(this._radialView.actor, {
                actionMode: Shell.ActionMode.POPUP,
            });
        } catch {
            this._grab = null;
        }
        try {
            this._stageCaptureId = this._tracker.connect(
                global.stage,
                'captured-event',
                (_stage, event) => this._onStageCapturedEvent(event)
            );
        } catch {
            this._stageCaptureId = 0;
        }
        try {
            global.stage.set_key_focus(this._radialView.actor);
        } catch {
            // Focus optional in headless environments
        }
    }

    _onStageCapturedEvent(event) {
        if (!this._radialView.isVisible)
            return Clutter.EVENT_PROPAGATE;
        if (event.type() !== Clutter.EventType.BUTTON_PRESS)
            return Clutter.EVENT_PROPAGATE;
        const [ex, ey] = event.get_coords();
        const [rx, ry] = this._radialView.actor.get_transformed_position();
        const [rw, rh] = this._radialView.actor.get_transformed_size();
        const inside = ex >= rx && ex <= rx + rw && ey >= ry && ey <= ry + rh;
        if (!inside) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _releaseGrab() {
        if (this._stageCaptureId) {
            this._tracker.disconnect(global.stage, this._stageCaptureId);
            this._stageCaptureId = 0;
        }
        if (!this._grab)
            return;
        const grab = this._grab;
        this._grab = null;
        try {
            Main.popModal(grab);
        } catch {
            // Grab already popped
        }
    }

    async openFromDrop(source, pointerX = null, pointerY = null, actor = null) {
        const [px, py] = pointerX !== null && pointerY !== null
            ? [pointerX, pointerY]
            : global.get_pointer();

        const droppedUris = extractUrisFromDropSource(source, actor);
        let filePaths = droppedUris.length > 0
            ? await this._deps.resolveUris(droppedUris)
            : [];

        if (filePaths.length === 0 && typeof this._deps.readDndFiles === 'function')
            filePaths = await this._deps.readDndFiles();

        if (filePaths.length === 0)
            filePaths = await this._deps.readClipboardFiles();

        await this.openForFiles(filePaths, px, py);
    }

    async openFromClipboard(pointerX = null, pointerY = null) {
        const [px, py] = pointerX !== null && pointerY !== null
            ? [pointerX, pointerY]
            : global.get_pointer();

        const filePaths = await this._deps.readClipboardFiles();
        await this.openForFiles(filePaths, px, py);
    }

    async openFromUris(uris, pointerX = null, pointerY = null) {
        const [px, py] = pointerX !== null && pointerY !== null
            ? [pointerX, pointerY]
            : global.get_pointer();

        const filePaths = await this._deps.resolveUris(uris);
        await this.openForFiles(filePaths, px, py);
    }

    async openForFiles(filePaths, pointerX, pointerY) {
        if (this._tracker.disposed)
            return;

        this._dropCapsule.hide();
        this._currentFiles = Array.isArray(filePaths) ? [...filePaths] : [];

        const availableTools = await this._deps.detectTools();
        if (this._tracker.disposed)
            return;

        const presets = this._deps.getPresets();
        const slices = buildMenuSlices(this._currentFiles, availableTools, presets);
        const workArea = this._getWorkAreaAt(pointerX, pointerY);

        this._radialView.open({
            pointerX,
            pointerY,
            workArea,
            filePaths: this._currentFiles,
            slices,
        });
        this._acquireGrab();
    }

    async _handleSelectAction(action) {
        if (this._running || this._currentFiles.length === 0)
            return;

        this._running = true;
        this._radialView.setBusy(true, 'Processing…');
        try {
            await this._deps.executeAction(action, this._currentFiles);
        } finally {
            this._running = false;
            this.close();
        }
    }

    onDragBegin(x, y) {
        if (!this._radialView.isVisible)
            this._dropCapsule.showAt(x, y);
    }

    onDragMotion(x, y) {
        if (!this._radialView.isVisible)
            this._dropCapsule.moveTo(x, y);
    }

    onDragEnd() {
        this._dropCapsule.hide();
    }

    close() {
        this._releaseGrab();
        this._radialView.close();
    }
}
