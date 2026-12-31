/**
 * docs/js/stagePreview.js
 *
 * Interactive Island/stage rendering, scene tab switching, quick-switcher,
 * modal Escape/focus orchestration, and [data-try] showcase navigation.
 */

import {
    AGENDA_ITEMS,
    AUDIO_OUTPUT_DEVICES,
    DEFAULT_PILL_ITEMS,
    ICON_MIC,
    ICON_MIC_MUTED,
    ICON_PAUSE,
    ICON_PLAY,
    ICON_VOLUME,
    ICON_VOLUME_MUTED,
    MEDIA_TRACKS,
    POWER_PROFILES,
    SCENE_HINTS,
} from './presets.js?v=17';
import {
    replaceSvgChildren,
    setOverlayInteractivity,
    updateSvgIcon,
} from './domHelpers.js?v=17';
import {getPhaseLabelText} from './focusPreview.js?v=17';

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
        compactLiveActivity,
        compactLiveFill,
        compactLivePct,
        compactNotifWrap,
        compactBattery,
        compactDndIcon,
        islandClock,
        expandedDate,
        expCalendarCard,
        expAgendaList,
        expBtBtn,
        expWifiBtn,
        expPowerBtn,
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
        expAudioOutBtn,
        expAudioOutMenu,
        expMicBtn,
        expBrightnessRange,
        expBrightnessText,
        expLiveActivityCard,
        expLiveTitle,
        expLivePct,
        expLiveFill,
        expLiveToggleBtn,
        expLiveDismissBtn,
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
        shelfOverlay,
        salahOverlay,
        touchpadOverlay,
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
    let liveTimer = 0;
    let flipRafId = 0;
    const flipCleanups = new Map();
    let capsuleCollapseCleanup = null;
    let capsuleCollapseTimer = 0;

    function prefersReducedMotion() {
        return typeof window.matchMedia === 'function' &&
            window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    function clearWindowFlipState() {
        if (flipRafId) {
            window.cancelAnimationFrame(flipRafId);
            flipRafId = 0;
        }
        for (const [el, cleanup] of flipCleanups.entries()) {
            cleanup();
            el.style.transition = '';
            el.style.transform = '';
            el.style.transformOrigin = '';
        }
        flipCleanups.clear();
    }

    function runWindowFlip(applyLayoutClasses) {
        const winEls = Array.from(stage.querySelectorAll('.stage-windows .win'));
        clearWindowFlipState();

        if (winEls.length === 0 || prefersReducedMotion()) {
            applyLayoutClasses();
            return;
        }

        const firstRects = new Map();
        for (const el of winEls) {
            const rect = el.getBoundingClientRect();
            const computed = window.getComputedStyle(el);
            if (rect.width > 0 && rect.height > 0 && Number.parseFloat(computed.opacity) > 0.01)
                firstRects.set(el, rect);
        }

        applyLayoutClasses();

        const animated = [];
        for (const el of winEls) {
            const first = firstRects.get(el);
            if (!first)
                continue;
            const last = el.getBoundingClientRect();
            if (last.width <= 0 || last.height <= 0)
                continue;

            const dx = first.left - last.left;
            const dy = first.top - last.top;
            const sx = first.width / last.width;
            const sy = first.height / last.height;
            if (
                Math.abs(dx) < 0.5 &&
                Math.abs(dy) < 0.5 &&
                Math.abs(sx - 1) < 0.005 &&
                Math.abs(sy - 1) < 0.005
            )
                continue;

            el.style.transformOrigin = 'top left';
            el.style.transition = 'none';
            el.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
            animated.push(el);
        }

        if (animated.length === 0)
            return;

        // Flush inverted transforms once before starting compositor transition
        stage.getBoundingClientRect();

        flipRafId = window.requestAnimationFrame(() => {
            flipRafId = 0;
            for (const el of animated) {
                el.style.transition = '';
                el.style.transform = '';

                let finished = false;
                let fallbackTimer = 0;
                const finish = () => {
                    if (finished)
                        return;
                    finished = true;
                    window.clearTimeout(fallbackTimer);
                    el.removeEventListener('transitionend', onEnd);
                    el.style.transition = '';
                    el.style.transform = '';
                    el.style.transformOrigin = '';
                    flipCleanups.delete(el);
                };
                const onEnd = event => {
                    if (event.target === el && event.propertyName === 'transform')
                        finish();
                };
                el.addEventListener('transitionend', onEnd);
                fallbackTimer = window.setTimeout(finish, 360);
                flipCleanups.set(el, () => {
                    finished = true;
                    window.clearTimeout(fallbackTimer);
                    el.removeEventListener('transitionend', onEnd);
                });
            }
        });
    }

    function cancelCapsuleCollapse() {
        if (capsuleCollapseTimer) {
            window.clearTimeout(capsuleCollapseTimer);
            capsuleCollapseTimer = 0;
        }
        if (capsuleCollapseCleanup) {
            capsuleCollapseCleanup();
            capsuleCollapseCleanup = null;
        }
    }

    function syncFocusCapsuleVisibility(show) {
        const wasHidden = focusCapsule.classList.contains('is-hidden');
        if (show) {
            cancelCapsuleCollapse();
            focusCapsule.classList.remove('is-collapsed');
            if (wasHidden) {
                // Ensure browser lays out the visible slot before removing is-hidden
                focusCapsule.getBoundingClientRect();
            }
            focusCapsule.classList.remove('is-hidden');
            return;
        }

        if (wasHidden && focusCapsule.classList.contains('is-collapsed'))
            return;

        focusCapsule.classList.add('is-hidden');
        if (prefersReducedMotion()) {
            cancelCapsuleCollapse();
            focusCapsule.classList.add('is-collapsed');
            return;
        }

        if (!capsuleCollapseCleanup) {
            const completeCollapse = () => {
                cancelCapsuleCollapse();
                if (focusCapsule.classList.contains('is-hidden'))
                    focusCapsule.classList.add('is-collapsed');
            };
            const onEnd = event => {
                if (event.target === focusCapsule && event.propertyName === 'opacity')
                    completeCollapse();
            };
            focusCapsule.addEventListener('transitionend', onEnd);
            capsuleCollapseTimer = window.setTimeout(completeCollapse, 280);
            capsuleCollapseCleanup = () => {
                focusCapsule.removeEventListener('transitionend', onEnd);
            };
        }
    }

    function ensureLiveActivityTimer() {
        if (state.liveActivityActive && state.liveActivityRunning && !liveTimer) {
            liveTimer = window.setInterval(() => {
                if (!state.liveActivityActive || !state.liveActivityRunning)
                    return;
                state.liveActivityProgress = state.liveActivityProgress >= 100
                    ? 12
                    : Math.min(100, state.liveActivityProgress + 6);
                renderLiveActivity();
            }, 1400);
        } else if ((!state.liveActivityActive || !state.liveActivityRunning) && liveTimer) {
            window.clearInterval(liveTimer);
            liveTimer = 0;
        }
    }

    function renderLiveActivity() {
        const isItemOn = id => state.pillItems.find(p => p.id === id)?.on !== false;
        const pct = Math.max(0, Math.min(100, Math.round(state.liveActivityProgress)));
        const scale = (pct / 100).toFixed(3);
        const showCompact = state.liveActivityActive && isItemOn('activity');
        if (compactLiveActivity) {
            compactLiveActivity.hidden = !showCompact;
            compactLiveActivity.classList.toggle('is-visible', showCompact);
        }
        if (compactLiveFill)
            compactLiveFill.style.transform = `scaleX(${scale})`;
        if (compactLivePct)
            compactLivePct.textContent = `${pct}%`;

        if (expLiveActivityCard)
            expLiveActivityCard.hidden = !state.liveActivityActive;
        if (expLiveTitle)
            expLiveTitle.textContent = state.liveActivityLabel;
        if (expLivePct)
            expLivePct.textContent = `${pct}%`;
        if (expLiveFill)
            expLiveFill.style.transform = `scaleX(${scale})`;
        if (expLiveToggleBtn) {
            expLiveToggleBtn.textContent = state.liveActivityRunning ? 'Pause' : 'Resume';
            expLiveToggleBtn.setAttribute('aria-pressed', String(state.liveActivityRunning));
        }
    }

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

    function renderAgendaList() {
        if (!expAgendaList)
            return;
        expAgendaList.textContent = '';
        for (const item of AGENDA_ITEMS) {
            const row = document.createElement('div');
            row.className = 'exp-agenda-row';
            const time = document.createElement('span');
            time.className = 'exp-agenda-time';
            time.textContent = item.time;
            const copy = document.createElement('span');
            copy.className = 'exp-agenda-copy';
            const title = document.createElement('strong');
            title.textContent = item.title;
            const meta = document.createElement('span');
            meta.textContent = item.meta;
            copy.append(title, meta);
            row.append(time, copy);
            expAgendaList.appendChild(row);
        }
    }

    function renderAudioOutMenu() {
        if (!expAudioOutMenu)
            return;
        expAudioOutMenu.hidden = !state.audioOutMenuOpen;
        if (!state.audioOutMenuOpen)
            return;
        expAudioOutMenu.textContent = '';
        for (const device of AUDIO_OUTPUT_DEVICES) {
            const active = state.audioOutId === device.id;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `exp-audio-out-item${active ? ' is-active' : ''}`;
            btn.setAttribute('aria-pressed', String(active));
            const label = document.createElement('span');
            label.textContent = device.label;
            const detail = document.createElement('small');
            detail.textContent = device.detail;
            btn.append(label, detail);
            btn.addEventListener('click', event => {
                event.stopPropagation();
                state.audioOutId = device.id;
                state.audioOutMenuOpen = false;
                showToast(`Audio output: ${device.label}`);
                render();
            });
            expAudioOutMenu.appendChild(btn);
        }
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
        state.calendarOpen = false;
        state.audioOutMenuOpen = false;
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
        const powerProfile = POWER_PROFILES[state.powerProfileIndex] || POWER_PROFILES[1];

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

        expandedDate.setAttribute('aria-expanded', String(state.calendarOpen));
        if (expCalendarCard) {
            expCalendarCard.hidden = !state.calendarOpen;
            if (state.calendarOpen)
                renderAgendaList();
        }

        if (expBtBtn) {
            expBtBtn.classList.toggle('is-active', state.btEnabled);
            expBtBtn.setAttribute('aria-pressed', String(state.btEnabled));
        }
        if (expWifiBtn) {
            expWifiBtn.classList.toggle('is-active', state.wifiEnabled);
            expWifiBtn.setAttribute('aria-pressed', String(state.wifiEnabled));
        }
        if (expPowerBtn) {
            expPowerBtn.textContent = powerProfile.label;
            expPowerBtn.setAttribute('aria-label', `Power profile: ${powerProfile.label}`);
        }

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
        if (expAudioOutBtn)
            expAudioOutBtn.setAttribute('aria-expanded', String(state.audioOutMenuOpen));
        renderAudioOutMenu();

        if (expMicBtn) {
            expMicBtn.setAttribute('aria-pressed', String(state.micMuted));
            expMicBtn.classList.toggle('is-muted', state.micMuted);
            expMicBtn.setAttribute('aria-label', state.micMuted ? 'Unmute microphone' : 'Mute microphone');
            expMicBtn.title = state.micMuted ? 'Unmute microphone' : 'Mute microphone';
            updateSvgIcon(
                expMicBtn,
                state.micMuted ? 'mic-muted' : 'mic-live',
                state.micMuted ? ICON_MIC_MUTED : ICON_MIC,
                {
                    width: '13',
                    height: '13',
                    viewBox: '0 0 16 16',
                    fill: 'none',
                    stroke: 'currentColor',
                    'stroke-width': '1.4',
                    'stroke-linecap': 'round',
                    'stroke-linejoin': 'round',
                }
            );
        }

        renderLiveActivity();
        ensureLiveActivityTimer();

        expNotifCard.style.display = state.notifCount > 0 ? '' : 'none';
        expNotifCount.textContent = `Notifications (${state.notifCount})`;
        expNotifRow.style.display = state.notifCount > 0 ? '' : 'none';

        // Stage modes (GPU-composited FLIP when layout classes change)
        const nextFullscreen = Boolean(state.fullscreen);
        const nextInset = Boolean(autoTileActive && !state.fullscreen);
        const nextInsetOff = Boolean(!state.insetEnabled && !state.fullscreen);
        const layoutChanged =
            stage.classList.contains('is-fullscreen') !== nextFullscreen ||
            stage.classList.contains('is-inset') !== nextInset ||
            stage.classList.contains('is-inset-off') !== nextInsetOff;

        const applyStageLayoutClasses = () => {
            stage.classList.toggle('is-fullscreen', nextFullscreen);
            stage.classList.toggle('is-inset', nextInset);
            stage.classList.toggle('is-inset-off', nextInsetOff);
        };
        if (layoutChanged)
            runWindowFlip(applyStageLayoutClasses);
        else
            applyStageLayoutClasses();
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

        const shelfOpen = state.scene === 'shelf';
        if (shelfOverlay) {
            shelfOverlay.classList.toggle('is-open', shelfOpen);
            setOverlayInteractivity(shelfOverlay, shelfOpen);
        }
        const salahOpen = state.scene === 'salah';
        if (salahOverlay) {
            salahOverlay.classList.toggle('is-open', salahOpen);
            setOverlayInteractivity(salahOverlay, salahOpen);
        }
        const touchpadOpen = state.scene === 'touchpad';
        if (touchpadOverlay) {
            touchpadOverlay.classList.toggle('is-open', touchpadOpen);
            setOverlayInteractivity(touchpadOverlay, touchpadOpen);
        }
        if ((shelfOpen || salahOpen || touchpadOpen) && controllers.extensions)
            controllers.extensions.renderStageOverlays();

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
            !state.micro &&
            !shelfOpen &&
            !salahOpen &&
            !touchpadOpen;
        syncFocusCapsuleVisibility(showCompanionCapsule);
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
            ? 'Click the date for Calendar/Agenda, try BT/Wi-Fi/Power, Volume/Mic, Night Light, or Live Activity.'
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
            showToast('Opened Settings');
            render();
            restoreFocusSafely(returnTarget, islandCompactBtn, getActiveSceneTab());
        });
        expandedDate.addEventListener('click', event => {
            event.stopPropagation();
            state.calendarOpen = !state.calendarOpen;
            render();
        });
        if (expBtBtn) {
            expBtBtn.addEventListener('click', event => {
                event.stopPropagation();
                state.btEnabled = !state.btEnabled;
                showToast(`Bluetooth ${state.btEnabled ? 'on' : 'off'}`);
                render();
            });
        }
        if (expWifiBtn) {
            expWifiBtn.addEventListener('click', event => {
                event.stopPropagation();
                state.wifiEnabled = !state.wifiEnabled;
                showToast(`Wi-Fi ${state.wifiEnabled ? 'connected' : 'off'}`);
                render();
            });
        }
        if (expPowerBtn) {
            expPowerBtn.addEventListener('click', event => {
                event.stopPropagation();
                state.powerProfileIndex = (state.powerProfileIndex + 1) % POWER_PROFILES.length;
                showToast(`Power profile: ${POWER_PROFILES[state.powerProfileIndex].label}`);
                render();
            });
        }
        expOverviewBtn.addEventListener('click', () => {
            state.expanded = false;
            state.editPillOpen = false;
            showToast('Opened Overview');
            render();
        });
        expCalendarBtn.addEventListener('click', event => {
            event.stopPropagation();
            state.calendarOpen = !state.calendarOpen;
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
            showToast(`Night Light ${state.nightLight ? 'on' : 'off'}`);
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
        if (expAudioOutBtn) {
            expAudioOutBtn.addEventListener('click', event => {
                event.stopPropagation();
                state.audioOutMenuOpen = !state.audioOutMenuOpen;
                render();
            });
        }
        if (expMicBtn) {
            expMicBtn.addEventListener('click', event => {
                event.stopPropagation();
                state.micMuted = !state.micMuted;
                showToast(state.micMuted ? 'Microphone muted' : 'Microphone live');
                render();
            });
        }
        if (expBrightnessRange) {
            expBrightnessRange.addEventListener('input', () => {
                state.brightness = Number(expBrightnessRange.value);
                render();
            });
        }
        if (expLiveToggleBtn) {
            expLiveToggleBtn.addEventListener('click', event => {
                event.stopPropagation();
                state.liveActivityRunning = !state.liveActivityRunning;
                showToast(state.liveActivityRunning ? 'Live Activity resumed' : 'Live Activity paused');
                render();
            });
        }
        if (expLiveDismissBtn) {
            expLiveDismissBtn.addEventListener('click', event => {
                event.stopPropagation();
                state.liveActivityActive = !state.liveActivityActive;
                if (state.liveActivityActive) {
                    state.liveActivityProgress = 24;
                    state.liveActivityRunning = true;
                }
                showToast(state.liveActivityActive ? 'Live Activity started' : 'Live Activity dismissed');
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
            if (state.audioOutMenuOpen && !isInside(expAudioOutMenu) && !isInside(expAudioOutBtn)) {
                state.audioOutMenuOpen = false;
                dirty = true;
            }
            if (state.expanded && !isInside(islandShell)) {
                state.expanded = false;
                state.editPillOpen = false;
                state.calendarOpen = false;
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
                state.calendarOpen = false;
                render();
                restoreFocusSafely(returnTarget, islandCompactBtn, getActiveSceneTab());
            } else if (
                state.scene === 'tools' ||
                state.scene === 'manager' ||
                state.scene === 'shelf' ||
                state.scene === 'salah' ||
                state.scene === 'touchpad' ||
                state.fullscreen ||
                state.micro
            ) {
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
                    state.managerHubTab = 'extensions';
                    state.managerSettingsExtId = null;
                    applyScene('manager');
                } else if (target === 'shelf') {
                    applyScene('shelf');
                } else if (target === 'salah') {
                    applyScene('salah');
                } else if (target === 'touchpad') {
                    applyScene('touchpad');
                } else if (target === 'fullscreen') {
                    applyScene('fullscreen');
                } else if (target === 'focus') {
                    applyScene('focus', {autoStart: true});
                }
                stage.scrollIntoView({
                    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
                    block: 'center',
                });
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
