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

import {PopupModalSession, getWorkAreaAtPoint} from '../lib/shared/popupModal.js';
import {formatMissingToolMessage} from '../logic/errorSanitizer.js';
import {buildMenuSlices} from '../logic/toolCapabilities.js';
import {buildRecipesSlice} from '../logic/workflowLogic.js';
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
     * @param {() => {imageResizePreset: string, pdfCompressPreset: string, videoCompressPreset?: string}} deps.getPresets
     * @param {(action: object, filePaths: string[], options?: {cancellable?: import('gi://Gio').Cancellable}) => Promise<void>} deps.executeAction
     * @param {() => void} [deps.cancelAction]
     * @param {(message: string) => void} [deps.onNotify]
     */
    constructor(tracker, deps) {
        this._tracker = tracker;
        this._deps = deps;
        this._currentFiles = [];
        this._running = false;
        this._operationToken = 0;
        this._openToken = 0;
        this._activeCancellable = null;
        this._dragSession = null;
        this._pendingOptions = {};

        this._radialView = new RadialMenuView(tracker, {
            onSelectAction: action => this._handleSelectAction(action),
            onDismiss: () => this.close(),
            onMissingTool: info => this._handleMissingTool(info),
        });

        this._dropCapsule = new DropCapsuleView(tracker, {
            onDrop: (source, x, y, actor) => {
                if (this._dragSession)
                    this._dragSession.handled = true;
                this.openFromDrop(source, x, y, actor).catch(() => {});
            },
        });

        this._modal = new PopupModalSession(tracker, {
            getActor: () => this._radialView.actor,
            isVisible: () => this._radialView.isVisible,
            onDismiss: () => this.close(),
            pushModal: (actor, params) => Main.pushModal(actor, params),
            popModal: grab => Main.popModal(grab),
            stage: global.stage,
            overview: Main.overview,
            layoutManager: Main.layoutManager,
            Clutter,
            actionMode: Shell.ActionMode.POPUP,
            dismissOnFocusLoss: true,
            dismissOnOverview: true,
            dismissOnMonitorsChanged: true,
        });
    }

    get isOpen() {
        return this._radialView.isVisible;
    }

    setThemeState(themeState) {
        this._radialView?.setThemeState?.(themeState);
    }

    _getWorkAreaAt(x, y) {
        return getWorkAreaAtPoint(x, y, {
            layoutManager: Main.layoutManager,
            display: global.display,
            Mtk,
        });
    }

    async openFromDrop(source, pointerX = null, pointerY = null, actor = null) {
        const [px, py] = Number.isFinite(pointerX) && Number.isFinite(pointerY)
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
        const [px, py] = Number.isFinite(pointerX) && Number.isFinite(pointerY)
            ? [pointerX, pointerY]
            : global.get_pointer();

        const filePaths = await this._deps.readClipboardFiles();
        await this.openForFiles(filePaths, px, py);
    }

    async openFromUris(uris, pointerX = null, pointerY = null, options = {}) {
        const [px, py] = Number.isFinite(pointerX) && Number.isFinite(pointerY)
            ? [pointerX, pointerY]
            : global.get_pointer();

        if (!Array.isArray(uris) || uris.length === 0)
            return {ok: false, reason: 'no-files'};

        this._pendingOptions = {
            stageBackToShelf: Boolean(options?.stageBackToShelf),
        };
        const filePaths = await this._deps.resolveUris(uris);
        return this.openForFiles(filePaths, px, py, {
            source: 'dbus',
            suppressEmptyNotification: Boolean(options?.suppressEmptyNotification),
        });
    }

    _cancelActiveOperation() {
        this._operationToken++;
        this._running = false;
        const active = this._activeCancellable;
        this._activeCancellable = null;
        if (active) {
            if (!active.is_cancelled()) {
                try {
                    active.cancel();
                } catch {
                    // Already cancelled
                }
            }
            this._tracker?.releaseCancellable?.(active);
        }
        this._deps.cancelAction?.();
    }

    _handleMissingTool(info) {
        const message = formatMissingToolMessage(info);
        this.close();
        this._deps.onNotify?.(message);
    }

    async openForFiles(filePaths, pointerX, pointerY, options = {}) {
        if (this._tracker.disposed)
            return {ok: false, reason: 'disposed'};

        const source = options?.source ?? 'clipboard';
        const suppressEmptyNotification = Boolean(options?.suppressEmptyNotification);

        this._dropCapsule.hide();
        const files = Array.isArray(filePaths) ? filePaths.filter(Boolean) : [];
        if (files.length === 0) {
            this.close();
            if (!suppressEmptyNotification) {
                const emptyMessage = source === 'dbus'
                    ? 'The selected files could not be found on disk.'
                    : 'Copy one or more files first, or drag them onto the drop capsule.';
                this._deps.onNotify?.(emptyMessage);
            }
            return {ok: false, reason: source === 'dbus' ? 'missing-files' : 'no-files'};
        }

        // Ensure any previous in-flight operation is cancelled before opening a fresh menu
        if (this._running || this._activeCancellable)
            this._cancelActiveOperation();

        const openToken = ++this._openToken;
        this._currentFiles = [...files];

        const availableTools = await this._deps.detectTools();
        if (this._tracker.disposed || this._openToken !== openToken)
            return {ok: false, reason: 'cancelled'};

        const presets = this._deps.getPresets();
        const slices = buildMenuSlices(this._currentFiles, availableTools, presets);
        const recipesSlice = buildRecipesSlice(
            this._currentFiles,
            presets?.customWorkflowsJson ?? '[]',
            availableTools
        );
        if (recipesSlice)
            slices.push(recipesSlice);

        const hasActionableSlice = Array.isArray(slices) && slices.some(
            slice => slice && (slice.enabled || Boolean(slice.missingPackage))
        );
        if (!hasActionableSlice) {
            this.close();
            if (!suppressEmptyNotification)
                this._deps.onNotify?.('No supported actions are available for this file type.');
            return {ok: false, reason: 'no-matching-action'};
        }

        const workArea = this._getWorkAreaAt(pointerX, pointerY);

        this._radialView.open({
            pointerX,
            pointerY,
            workArea,
            filePaths: this._currentFiles,
            slices,
        });
        if (!this._modal.acquire()) {
            this.close();
            return {ok: false, reason: 'modal-unavailable'};
        }
        return {ok: true, reason: ''};
    }

    async _handleSelectAction(action) {
        if (this._running || this._currentFiles.length === 0)
            return;

        const token = ++this._operationToken;
        const files = [...this._currentFiles];
        const cancellable = this._tracker.createCancellable();
        this._activeCancellable = cancellable;
        this._running = true;

        const releaseModalEarly = action?.action === 'extract-archive';
        if (releaseModalEarly) {
            this._modal.release();
            this._radialView.close();
        } else {
            this._radialView.setBusy(true, 'Processing…');
        }

        try {
            await this._deps.executeAction(action, files, {
                cancellable,
                stageBackToShelf: Boolean(this._pendingOptions?.stageBackToShelf),
            });
        } finally {
            this._tracker?.releaseCancellable?.(cancellable);
            if (this._operationToken === token) {
                this._running = false;
                this._activeCancellable = null;
                if (!releaseModalEarly)
                    this.close();
            }
        }
    }

    _startDragPrefetch(session) {
        if (!session || session.prefetchStarted || typeof this._deps.readDndFiles !== 'function')
            return;
        session.prefetchStarted = true;
        session.prefetchPromise = Promise.resolve(this._deps.readDndFiles())
            .then(paths => {
                const valid = Array.isArray(paths) ? paths : [];
                if (this._dragSession === session || session.pendingDrop)
                    session.prefetchedFiles = valid;
                return valid;
            })
            .catch(() => []);
    }

    onDragBegin(x, y) {
        if (this._radialView.isVisible)
            return;
        this._dragSession = {
            hovering: false,
            handled: false,
            pendingDrop: false,
            prefetchStarted: false,
            prefetchedFiles: null,
            prefetchPromise: null,
            lastX: x,
            lastY: y,
        };
        this._dropCapsule.showAt(x, y);
    }

    onDragMotion(x, y) {
        if (this._radialView.isVisible)
            return;
        if (!this._dragSession)
            this.onDragBegin(x, y);

        this._dropCapsule.moveTo(x, y);
        const hovering = this._dropCapsule.containsPoint(x, y);
        this._dropCapsule.setHovered(hovering);

        if (this._dragSession) {
            this._dragSession.lastX = x;
            this._dragSession.lastY = y;
            this._dragSession.hovering = hovering;
            if (hovering)
                this._startDragPrefetch(this._dragSession);
        }
    }

    onDragEnd() {
        const session = this._dragSession;
        this._dragSession = null;

        const pointer = typeof global.get_pointer === 'function' ? global.get_pointer() : null;
        const px = Array.isArray(pointer) && Number.isFinite(pointer[0]) ? pointer[0] : (session?.lastX ?? 0);
        const py = Array.isArray(pointer) && Number.isFinite(pointer[1]) ? pointer[1] : (session?.lastY ?? 0);
        const mods = Array.isArray(pointer) && Number.isFinite(pointer[2]) ? pointer[2] : 0;
        const primaryReleased = (mods & Clutter.ModifierType.BUTTON1_MASK) === 0;
        const droppedOnCapsule = Boolean(
            session &&
            !session.handled &&
            !this._radialView.isVisible &&
            primaryReleased &&
            (session.hovering || this._dropCapsule.containsPoint(px, py))
        );

        this._dropCapsule.hide();

        if (!droppedOnCapsule)
            return;

        session.pendingDrop = true;
        this._completeExternalDrop(session, px, py).catch(() => {});
    }

    async _completeExternalDrop(session, px, py) {
        let filePaths = Array.isArray(session.prefetchedFiles) ? session.prefetchedFiles : [];
        if (filePaths.length === 0 && session.prefetchPromise) {
            const resolved = await session.prefetchPromise;
            if (Array.isArray(resolved) && resolved.length > 0)
                filePaths = resolved;
        }
        if (filePaths.length === 0 && typeof this._deps.readDndFiles === 'function')
            filePaths = await this._deps.readDndFiles();
        if (filePaths.length === 0 || this._tracker.disposed)
            return;

        await this.openForFiles(filePaths, px, py);
    }

    close() {
        this._openToken++;
        this._pendingOptions = {};
        if (this._running || this._activeCancellable)
            this._cancelActiveOperation();
        this._modal.release();
        this._radialView.close();
    }
}
