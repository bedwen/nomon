/**
 * docs/js/stagePreview.js
 *
 * Interactive Island/stage rendering, scene tab switching, quick-switcher,
 * modal Escape/focus orchestration, and [data-try] showcase navigation.
 */

import {
    DEFAULT_PILL_ITEMS,
    ICON_PAUSE,
    ICON_PLAY,
    ICON_VOLUME,
    ICON_VOLUME_MUTED,
    MEDIA_TRACKS,
    SCENE_HINTS,
} from './presets.js?v=15';
import {
    replaceSvgChildren,
    setOverlayInteractivity,
    updateSvgIcon,
} from './domHelpers.js?v=15';
import {getPhaseLabelText} from './focusPreview.js?v=15';

export function createStageController({
    state,
    elements,
    controllers,
    showToast,
    restoreFocusSafely,
    ensureTicker,
}) {
    const {
        stage,
        sceneHint,
        islandShell,
        islandCompactBtn,
        islandMicroBtn,
        islandCloseBtn,
        compactWsNum,
        compactMediaDot,
        compactNotifWrap,
        compactBattery,
        compactDndIcon,
        islandClock,
        expandedDate,
        islandInlineFocus,
        inlineFocusDot,
        expOverviewBtn,
        expCalendarBtn,
        expEditPillBtn,
        expPillEditor,
        expPillResetBtn,
        expEditorChips,
        expDndBtn,
        expNightBtn,
        expQuickToolsBtn,
        expLockBtn,
        expInsetBtn,
        expAutoTileBtn,
        expFocusBar,
        expandedFocusToggle,
        expandedFocusMode,
        expMuteBtn,
        expVolumeRange,
        expVolumeText,
        expBrightnessRange,
        expBrightnessText,
        expNotifCard,
        expNotifCount,
        expNotifRow,
        expClearNotifBtn,
        expDismissNotifBtn,
        expMediaPrevBtn,
        expMediaPlayBtn,
        expMediaNextBtn,
        expMediaTitle,
        expMediaArtist,
        expMediaSeekRange,
        expMediaElapsed,
        expMediaDuration,
        gnomeMusicTitle,
        gnomeMusicStatus,
        gnomePlayCircle,
        paneFocusTag,
        paneFocusAudio,
        focusAppOverlay,
        fappTabTimer,
        fappTabStats,
        fappCloseBtn,
        fappTimerView,
        fappStatsView,
        fappRingArc,
        fappRingPhase,
        fappRingTag,
        fappToggleBtn,
        fappPhaseBtns,
        fappTagDropdown,
        fappTagTrigger,
        fappAudioBtns,
        managerOverlay,
        focusCapsule,
        capsuleFocusDot,
        capsuleToggleIcon,
        dockFocusItem,
        radialOverlay,
        clipOverlay,
        clipIncognitoBtn,
        clipIncognitoBanner,
        clipFilterBtns,
        quickSwitcher,
        quickRadialBtn,
        quickClipBtn,
        sceneTabs,
        expWsBtns,
    } = elements;

    const sceneTabsList = Array.from(sceneTabs);
    let islandReturnTarget = null;

    function getActiveSceneTab() {
        return sceneTabsList.find(tab => tab.dataset.scene === state.scene) || sceneTabsList[0] || null;
    }

    function clearInitialIslandCue() {
        islandCompactBtn.classList.remove('has-initial-cue');
    }

    function updateClock() {
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        islandClock.textContent = `${hh}:${mm}`;
        const datePart = now.toLocaleDateString('en-US', {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
        });
        expandedDate.textContent = `${datePart} · ${hh}:${mm}`;
    }

    function renderPillEditor() {
        expEditorChips.textContent = '';
        for (const item of state.pillItems) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = `exp-editor-chip${item.on ? '' : ' is-off'}`;
            chip.textContent = item.label;
            chip.setAttribute('aria-pressed', String(item.on));
            chip.addEventListener('click', event => {
                event.stopPropagation();
                item.on = !item.on;
                render();
            });
            expEditorChips.appendChild(chip);
        }
    }

    function applyScene(id, options = {}) {
        state.scene = id;
        state.expanded = false;
        state.editPillOpen = false;
        state.focusAppOpen = false;
        state.focusTagMenuOpen = false;
        state.micro = false;
        state.fullscreen = false;
        state.inset = false;

        if (id === 'workspace') {
            state.insetEnabled = true;
            state.inset = true;
        } else if (id === 'tools') {
            state.quickTool = options.tool === 'clip' ? 'clip' : 'radial';
            if (state.quickTool === 'radial')
                state.activeRadialParent = 'convert';
        } else if (id === 'fullscreen') {
            state.fullscreen = true;
            state.micro = true;
        } else if (id === 'focus' && options.autoStart) {
            state.focusMode = 'companion';
            state.focusStatus = 'running';
            ensureTicker();
        }

        render();
    }

    function render() {
        const isBreak = state.focusPhase !== 'focus';
        const isPaused = state.focusStatus === 'paused';
        const isRunning = state.focusStatus === 'running';
        const isToolsScene = state.scene === 'tools';
        const radialOpen = isToolsScene && state.quickTool === 'radial';
        const clipOpen = isToolsScene && state.quickTool === 'clip';
        const autoDndOn = state.dnd || (isRunning && !isBreak);
        const isItemOn = id => state.pillItems.find(p => p.id === id)?.on !== false;
        const track = MEDIA_TRACKS[state.trackIndex] || MEDIA_TRACKS[0];

        // Island modes
        islandShell.classList.toggle('is-expanded', state.expanded);
        islandShell.classList.toggle('is-micro', state.micro && !state.expanded);
        islandCompactBtn.setAttribute('aria-expanded', String(state.expanded));

        compactWsNum.textContent = String(state.workspace);
        compactWsNum.style.display = isItemOn('workspace') ? '' : 'none';
        compactMediaDot.classList.toggle('is-visible', isItemOn('media') && state.mediaPlaying);
        islandClock.style.display = isItemOn('clock') ? '' : 'none';
        compactNotifWrap.style.display = isItemOn('notifications') ? '' : 'none';
        compactNotifWrap.classList.toggle('is-clear', state.notifCount === 0);
        compactBattery.style.display = isItemOn('battery') ? '' : 'none';
        compactDndIcon.classList.toggle('is-visible', autoDndOn);

        expEditPillBtn.setAttribute('aria-pressed', String(state.editPillOpen));
        expPillEditor.hidden = !state.editPillOpen;
        if (state.editPillOpen)
            renderPillEditor();

        for (const btn of expWsBtns) {
            const active = Number(btn.dataset.ws) === state.workspace;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
        }

        expDndBtn.classList.toggle('is-active', autoDndOn);
        expDndBtn.setAttribute('aria-pressed', String(autoDndOn));
        expNightBtn.classList.toggle('is-active', state.nightLight);
        expNightBtn.setAttribute('aria-pressed', String(state.nightLight));
        expInsetBtn.classList.toggle('is-active', state.insetEnabled);
        expInsetBtn.setAttribute('aria-pressed', String(state.insetEnabled));
        const autoTileActive = state.inset;
        expAutoTileBtn.disabled = false;
        expAutoTileBtn.setAttribute('aria-disabled', 'false');
        expAutoTileBtn.classList.toggle('is-active', autoTileActive);
        expAutoTileBtn.setAttribute('aria-pressed', String(autoTileActive));

        expFocusBar.hidden = false;

        const displayVol = state.muted ? 0 : state.volume;
        expVolumeRange.value = String(displayVol);
        expVolumeText.textContent = `${displayVol}%`;
        if (expBrightnessRange && expBrightnessText) {
            expBrightnessRange.value = String(state.brightness);
            expBrightnessText.textContent = `${state.brightness}%`;
        }
        expMuteBtn.setAttribute('aria-pressed', String(state.muted));
        expMuteBtn.setAttribute('aria-label', state.muted ? 'Unmute audio' : 'Mute audio');
        expMuteBtn.title = state.muted ? 'Unmute audio' : 'Mute audio';
        updateSvgIcon(
            expMuteBtn,
            state.muted ? 'muted' : 'unmuted',
            state.muted ? ICON_VOLUME_MUTED : ICON_VOLUME,
            {
                width: '14',
                height: '14',
                viewBox: '0 0 16 16',
                fill: 'none',
                stroke: 'currentColor',
                'stroke-width': '1.4',
                'stroke-linecap': 'round',
            }
        );

        expNotifCard.style.display = state.notifCount > 0 ? '' : 'none';
        expNotifCount.textContent = `Notifications (${state.notifCount})`;
        expNotifRow.style.display = state.notifCount > 0 ? '' : 'none';

        // Stage modes
        stage.classList.toggle('is-fullscreen', state.fullscreen);
        stage.classList.toggle('is-inset', autoTileActive && !state.fullscreen);
        stage.classList.toggle('is-inset-off', !state.insetEnabled && !state.fullscreen);
        dockFocusItem?.classList.toggle('is-running', autoTileActive || isRunning || isPaused);

        // Media play/pause + track sync across Island and GNOME Music
        const mediaIcon = state.mediaPlaying ? ICON_PAUSE : ICON_PLAY;
        const mediaState = state.mediaPlaying ? 'playing' : 'paused';
        const mediaLabel = state.mediaPlaying ? 'Pause media' : 'Play media';
        expMediaPlayBtn.setAttribute('aria-pressed', String(state.mediaPlaying));
        expMediaPlayBtn.setAttribute('aria-label', mediaLabel);
        expMediaPlayBtn.title = mediaLabel;
        updateSvgIcon(expMediaPlayBtn, mediaState, mediaIcon, {
            width: '12',
            height: '12',
            viewBox: '0 0 16 16',
            fill: 'currentColor',
        });
        updateSvgIcon(gnomePlayCircle, mediaState, mediaIcon, {
            width: '10',
            height: '10',
            viewBox: '0 0 16 16',
            fill: 'currentColor',
        });
        expMediaTitle.textContent = track.title;
        expMediaArtist.textContent = track.artist;
        const totalSec = track.durationSec || 246;
        const elapsedSec = Math.round((totalSec * state.mediaPosition) / 100);
        const fmtTime = sec => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
        if (expMediaSeekRange && expMediaElapsed && expMediaDuration) {
            expMediaSeekRange.value = String(state.mediaPosition);
            expMediaElapsed.textContent = fmtTime(elapsedSec);
            expMediaDuration.textContent = fmtTime(totalSec);
            expMediaSeekRange.setAttribute('aria-valuetext', `${fmtTime(elapsedSec)} of ${fmtTime(totalSec)}`);
        }
        gnomeMusicTitle.textContent = track.title;
        gnomeMusicStatus.textContent = `${track.artist} · ${state.mediaPlaying ? 'Playing' : 'Paused'}`;

        // Standalone Nomon Focus GTK app overlay sync
        focusAppOverlay.classList.toggle('is-open', state.focusAppOpen);
        setOverlayInteractivity(focusAppOverlay, state.focusAppOpen);
        fappTabTimer.classList.toggle('is-active', state.focusAppTab === 'timer');
        fappTabTimer.setAttribute('aria-selected', String(state.focusAppTab === 'timer'));
        fappTabTimer.setAttribute('tabindex', state.focusAppTab === 'timer' ? '0' : '-1');
        fappTabStats.classList.toggle('is-active', state.focusAppTab === 'stats');
        fappTabStats.setAttribute('aria-selected', String(state.focusAppTab === 'stats'));
        fappTabStats.setAttribute('tabindex', state.focusAppTab === 'stats' ? '0' : '-1');
        fappTimerView.hidden = state.focusAppTab !== 'timer';
        fappStatsView.hidden = state.focusAppTab !== 'stats';

        fappRingArc.setAttribute('stroke', isBreak ? '#78aeed' : '#ffffff');
        fappRingPhase.textContent = getPhaseLabelText(state.focusPhase).toUpperCase();
        fappRingTag.textContent = isPaused ? 'Paused' : state.focusTag;
        fappToggleBtn.textContent = isRunning ? 'Pause' : (isPaused ? 'Resume' : `Start ${getPhaseLabelText(state.focusPhase)}`);
        paneFocusTag.textContent = state.focusTag;
        paneFocusAudio.textContent = state.focusAudio === 'Off' ? 'Sound off' : state.focusAudio;

        for (const btn of fappPhaseBtns) {
            const active = btn.dataset.fphase === state.focusPhase;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
        }
        controllers.focus.renderFocusTagDropdown();
        for (const btn of fappAudioBtns) {
            const active = btn.dataset.faudio === state.focusAudio;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
        }

        // Overlays
        const managerOpen = state.scene === 'manager';
        managerOverlay.classList.toggle('is-open', managerOpen);
        setOverlayInteractivity(managerOverlay, managerOpen);
        if (managerOpen)
            controllers.manager.renderManager();

        radialOverlay.classList.toggle('is-open', radialOpen);
        setOverlayInteractivity(radialOverlay, radialOpen);
        if (radialOpen)
            controllers.radial.renderRadialWheel();

        clipOverlay.classList.toggle('is-open', clipOpen);
        clipOverlay.classList.toggle('has-incognito', state.clipIncognito);
        setOverlayInteractivity(clipOverlay, clipOpen);
        clipIncognitoBtn.classList.toggle('is-active', state.clipIncognito);
        clipIncognitoBtn.setAttribute('aria-pressed', String(state.clipIncognito));
        clipIncognitoBanner.classList.toggle('is-visible', state.clipIncognito);
        for (const btn of clipFilterBtns) {
            const active = btn.dataset.clipFilter === state.clipFilter;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
        }
        if (clipOpen)
            controllers.clip.renderClipList();

        quickSwitcher.classList.toggle('is-visible', isToolsScene);
        if (isToolsScene)
            quickSwitcher.removeAttribute('inert');
        else
            quickSwitcher.setAttribute('inert', '');

        quickRadialBtn.classList.toggle('is-active', state.quickTool === 'radial');
        quickRadialBtn.setAttribute('aria-pressed', String(state.quickTool === 'radial'));
        quickClipBtn.classList.toggle('is-active', state.quickTool === 'clip');
        quickClipBtn.setAttribute('aria-pressed', String(state.quickTool === 'clip'));

        // Companion Focus capsule strictly hidden in fullscreen, micro-capsule, or integrated mode
        const showCompanionCapsule =
            state.focusMode === 'companion' &&
            !state.fullscreen &&
            !state.micro;
        focusCapsule.classList.toggle('is-hidden', !showCompanionCapsule);
        focusCapsule.classList.toggle('is-paused', isPaused);
        setOverlayInteractivity(focusCapsule, showCompanionCapsule);

        // Inline Focus inside Island (integrated mode)
        const showInlineFocus = state.focusMode === 'integrated' && (isRunning || isPaused);
        islandInlineFocus.classList.toggle('is-visible', showInlineFocus);

        for (const dot of [inlineFocusDot, capsuleFocusDot]) {
            dot.classList.toggle('is-break', isBreak);
            dot.classList.toggle('is-paused', isPaused);
        }

        controllers.focus.renderFocusTick();
        replaceSvgChildren(capsuleToggleIcon, isRunning ? ICON_PAUSE : ICON_PLAY);
        expandedFocusToggle.classList.toggle('is-active', isRunning);
        expandedFocusMode.textContent = state.focusMode === 'companion' ? 'Side' : 'Inline';

        // Scene tabs & hint
        let activeSceneTabId = '';
        for (const tab of sceneTabs) {
            const active = tab.dataset.scene === state.scene;
            tab.setAttribute('aria-selected', String(active));
            tab.setAttribute('tabindex', active ? '0' : '-1');
            if (active && tab.id)
                activeSceneTabId = tab.id;
        }
        if (activeSceneTabId)
            stage.setAttribute('aria-labelledby', activeSceneTabId);

        sceneHint.textContent = state.expanded
            ? 'Try Workspaces, Inset / Auto-Tile, Volume mute, or customize the compact pill.'
            : (clipOpen ? SCENE_HINTS.clip : (SCENE_HINTS[state.scene] || SCENE_HINTS.focus));
    }

    function bindEvents() {
        islandCompactBtn.addEventListener('click', () => {
            clearInitialIslandCue();
            islandReturnTarget = islandCompactBtn;
            state.expanded = true;
            state.micro = false;
            render();
        });
        islandMicroBtn.addEventListener('click', () => applyScene('focus'));
        islandCloseBtn.addEventListener('click', () => {
            const returnTarget = islandReturnTarget;
            islandReturnTarget = null;
            state.expanded = false;
            state.editPillOpen = false;
            showToast('Opened Quick Settings');
            render();
            restoreFocusSafely(returnTarget, islandCompactBtn, getActiveSceneTab());
        });
        expOverviewBtn.addEventListener('click', () => {
            state.expanded = false;
            state.editPillOpen = false;
            showToast('Opened Overview');
            render();
        });
        expCalendarBtn.addEventListener('click', () => {
            state.expanded = false;
            state.editPillOpen = false;
            showToast('Opened Calendar');
            render();
        });

        for (const btn of expWsBtns) {
            btn.addEventListener('click', () => {
                state.workspace = Number(btn.dataset.ws);
                render();
            });
        }
        expDndBtn.addEventListener('click', () => {
            state.dnd = !state.dnd;
            render();
        });
        expNightBtn.addEventListener('click', () => {
            state.nightLight = !state.nightLight;
            render();
        });
        expQuickToolsBtn.addEventListener('click', () => applyScene('tools', {tool: 'radial'}));
        expLockBtn.addEventListener('click', () => {
            state.expanded = false;
            state.editPillOpen = false;
            showToast('Screen locked');
            render();
        });
        expInsetBtn.addEventListener('click', () => {
            state.insetEnabled = !state.insetEnabled;
            showToast(state.insetEnabled ? 'Inset padding active' : 'Inset padding disabled');
            render();
        });
        expAutoTileBtn.addEventListener('click', () => {
            state.inset = !state.inset;
            state.scene = state.inset ? 'workspace' : 'focus';
            render();
        });
        expMuteBtn.addEventListener('click', () => {
            if (!state.muted) {
                state.lastVolume = state.volume > 0 ? state.volume : (state.lastVolume || 72);
                state.muted = true;
            } else {
                state.muted = false;
                if (state.volume === 0)
                    state.volume = state.lastVolume || 72;
            }
            render();
        });
        expVolumeRange.addEventListener('input', () => {
            const val = Number(expVolumeRange.value);
            state.volume = val;
            if (val === 0) {
                state.muted = true;
            } else {
                state.muted = false;
                state.lastVolume = val;
            }
            render();
        });
        if (expBrightnessRange) {
            expBrightnessRange.addEventListener('input', () => {
                state.brightness = Number(expBrightnessRange.value);
                render();
            });
        }
        expClearNotifBtn.addEventListener('click', () => {
            state.notifCount = 0;
            render();
        });
        expDismissNotifBtn.addEventListener('click', () => {
            state.notifCount = 0;
            render();
        });
        expMediaPrevBtn.addEventListener('click', () => {
            state.trackIndex = (state.trackIndex - 1 + MEDIA_TRACKS.length) % MEDIA_TRACKS.length;
            state.mediaPosition = 0;
            render();
        });
        expMediaPlayBtn.addEventListener('click', () => {
            state.mediaPlaying = !state.mediaPlaying;
            render();
        });
        expMediaNextBtn.addEventListener('click', () => {
            state.trackIndex = (state.trackIndex + 1) % MEDIA_TRACKS.length;
            state.mediaPosition = 0;
            render();
        });
        if (expMediaSeekRange) {
            expMediaSeekRange.addEventListener('input', () => {
                state.mediaPosition = Number(expMediaSeekRange.value);
                render();
            });
        }
        expEditPillBtn.addEventListener('click', () => {
            state.editPillOpen = !state.editPillOpen;
            render();
        });
        expPillResetBtn.addEventListener('click', () => {
            state.pillItems = DEFAULT_PILL_ITEMS.map(item => ({...item}));
            showToast('Compact pill reset to default');
            render();
        });
        stage.addEventListener('click', event => {
            const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
            const isInside = el => Boolean(el && (path.length ? path.includes(el) : el.contains(event.target)));
            let dirty = false;
            if (state.focusTagMenuOpen && !isInside(fappTagDropdown)) {
                state.focusTagMenuOpen = false;
                dirty = true;
            }
            if (state.expanded && !isInside(islandShell)) {
                state.expanded = false;
                state.editPillOpen = false;
                dirty = true;
            }
            if (dirty)
                render();
        });

        // Quick Tools switcher
        quickRadialBtn.addEventListener('click', () => {
            state.quickTool = 'radial';
            state.activeRadialParent = 'convert';
            render();
        });
        quickClipBtn.addEventListener('click', () => {
            state.quickTool = 'clip';
            render();
        });

        radialOverlay.addEventListener('click', event => {
            if (event.target === radialOverlay)
                applyScene('focus');
        });

        for (const tab of sceneTabsList) {
            tab.addEventListener('click', () => {
                clearInitialIslandCue();
                applyScene(tab.dataset.scene);
            });
            tab.addEventListener('keydown', event => {
                const index = sceneTabsList.indexOf(tab);
                if (index < 0)
                    return;
                let nextIndex = -1;
                if (event.key === 'ArrowRight')
                    nextIndex = (index + 1) % sceneTabsList.length;
                else if (event.key === 'ArrowLeft')
                    nextIndex = (index - 1 + sceneTabsList.length) % sceneTabsList.length;
                else if (event.key === 'Home')
                    nextIndex = 0;
                else if (event.key === 'End')
                    nextIndex = sceneTabsList.length - 1;

                if (nextIndex >= 0) {
                    event.preventDefault();
                    clearInitialIslandCue();
                    const nextTab = sceneTabsList[nextIndex];
                    applyScene(nextTab.dataset.scene);
                    nextTab.focus();
                }
            });
        }

        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape')
                return;
            if (state.focusTagMenuOpen) {
                state.focusTagMenuOpen = false;
                render();
                restoreFocusSafely(fappTagTrigger, fappCloseBtn);
            } else if (state.focusAppOpen) {
                controllers.focus.closeFocusApp();
            } else if (state.expanded) {
                const returnTarget = islandReturnTarget;
                islandReturnTarget = null;
                state.expanded = false;
                state.editPillOpen = false;
                render();
                restoreFocusSafely(returnTarget, islandCompactBtn, getActiveSceneTab());
            } else if (state.scene === 'tools' || state.scene === 'manager' || state.fullscreen || state.micro) {
                applyScene('focus');
                restoreFocusSafely(getActiveSceneTab(), islandCompactBtn);
            }
        });

        for (const btn of document.querySelectorAll('[data-try]')) {
            btn.addEventListener('click', () => {
                clearInitialIslandCue();
                const target = btn.getAttribute('data-try');
                if (target === 'island') {
                    applyScene('focus');
                    state.expanded = true;
                    render();
                } else if (target === 'workspace') {
                    applyScene('workspace');
                } else if (target === 'file' || target === 'tools') {
                    applyScene('tools', {tool: 'radial'});
                } else if (target === 'clip') {
                    applyScene('tools', {tool: 'clip'});
                } else if (target === 'manager') {
                    applyScene('manager');
                } else if (target === 'shelf') {
                    state.selectedMgrId = 'shelf';
                    applyScene('manager');
                } else if (target === 'salah') {
                    state.selectedMgrId = 'salah';
                    applyScene('manager');
                } else if (target === 'touchpad') {
                    state.selectedMgrId = 'touchpad';
                    applyScene('manager');
                } else if (target === 'fullscreen') {
                    applyScene('fullscreen');
                } else if (target === 'focus') {
                    applyScene('focus', {autoStart: true});
                }
                stage.scrollIntoView({behavior: 'smooth', block: 'center'});
            });
        }
    }

    return {
        updateClock,
        applyScene,
        render,
        getActiveSceneTab,
        bindEvents,
    };
}
