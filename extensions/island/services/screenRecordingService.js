/**
 * services/screenRecordingService.js
 *
 * Single responsibility: observe GNOME Shell's built-in screencast state via
 * Main.screenshotUI, track elapsed recording time only while recording, and
 * expose a one-click stop() command.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class ScreenRecordingService {
    constructor(tracker, onChange) {
        this._tracker = tracker;
        this._onChange = onChange;
        this._timerId = 0;
        this._seconds = 0;

        if (Main.screenshotUI) {
            this._tracker.connect(
                Main.screenshotUI,
                'notify::screencast-in-progress',
                () => this._sync()
            );
        }

        this._tracker.addCleanup(() => this._stopTimer());
        this._sync();
    }

    _sync() {
        const recording = Boolean(Main.screenshotUI?.screencast_in_progress);
        if (recording && !this._tracker.disposed) {
            if (!this._timerId) {
                this._seconds = 0;
                this._emit(true);
                this._timerId = this._tracker.timeoutSeconds(1, () => {
                    if (this._tracker.disposed) {
                        this._timerId = 0;
                        return false;
                    }
                    this._seconds += 1;
                    this._emit(true);
                    return true;
                });
            }
        } else {
            this._stopTimer();
            this._seconds = 0;
            this._emit(false);
        }
    }

    _stopTimer() {
        if (this._timerId) {
            const id = this._timerId;
            this._timerId = 0;
            this._tracker.removeSource(id);
        }
    }

    _emit(recording) {
        const mins = Math.floor(this._seconds / 60);
        const secs = String(this._seconds % 60).padStart(2, '0');
        this._onChange?.({
            recording,
            elapsedText: `${mins}:${secs}`,
        });
    }

    stop() {
        Main.screenshotUI?.stopScreencast?.();
    }
}
