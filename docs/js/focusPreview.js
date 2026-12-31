/**
 * docs/js/focusPreview.js
 *
 * Focus timer state transitions, 1-second tick updates, standalone Focus GTK
 * app modal lifecycle, WAI-ARIA tablist navigation, and session tag dropdown.
 */

import {
    FOCUS_SEC,
    LONG_BREAK_SEC,
    RING_CIRC,
    SHORT_BREAK_SEC,
} from './presets.js?v=17';
import {formatMMSS, replaceWithSvgMarkup} from './domHelpers.js?v=17';

export function getPhaseDuration(phase) {
    if (phase === 'short_break')
        return SHORT_BREAK_SEC;
    if (phase === 'long_break')
        return LONG_BREAK_SEC;
    return FOCUS_SEC;
}

export function getPhaseLabelText(phase) {
    if (phase === 'short_break')
        return 'Short Break';
    if (phase === 'long_break')
        return 'Long Break';
    return 'Focus';
}

export function createFocusController({
    state,
    elements,
    showToast,
    render,
    ensureTicker,
    restoreFocusSafely,
    getActiveSceneTab,
}) {
    const {
        islandCompactBtn,
        inlineFocusTime,
        expandedFocusToggle,
        expandedFocusSkip,
        expandedFocusMode,
        expandedOpenFocusAppBtn,
        capsuleOpenBtn,
        capsuleFocusTime,
        capsuleToggleBtn,
        capsuleSkipBtn,
        paneFocusTime,
        dockFocusItem,
        fappTabTimer,
        fappTabStats,
        fappCloseBtn,
        fappRingArc,
        fappRingTime,
        fappResetBtn,
        fappToggleBtn,
        fappSkipBtn,
        fappPhaseBtns,
        fappTagDropdown,
        fappTagTrigger,
        fappTagSelected,
        fappTagMenu,
        fappTagList,
        fappTagNewInput,
        fappTagAddBtn,
        fappAudioBtns,
    } = elements;

    let focusAppReturnTarget = null;

    function renderFocusTick() {
        const timeText = formatMMSS(state.focusRemaining);
        const isBreak = state.focusPhase !== 'focus';
        const progress = state.focusTotal > 0 ? Math.max(0, Math.min(1, state.focusRemaining / state.focusTotal)) : 1;

        fappRingArc.setAttribute('stroke-dashoffset', (RING_CIRC * (1 - progress)).toFixed(2));
        fappRingTime.textContent = timeText;
        inlineFocusTime.textContent = timeText;
        capsuleFocusTime.textContent = timeText;
        paneFocusTime.textContent = timeText;
        expandedFocusToggle.textContent = `${isBreak ? 'Break' : 'Focus'} · ${timeText}`;
    }

    function toggleFocus() {
        state.focusStatus = state.focusStatus === 'running' ? 'paused' : 'running';
        ensureTicker();
        render();
    }

    function setFocusPhase(phase) {
        state.focusPhase = phase;
        state.focusTotal = getPhaseDuration(phase);
        state.focusRemaining = state.focusTotal;
        state.focusStatus = 'idle';
        ensureTicker();
        render();
    }

    function resetFocus() {
        state.focusTotal = getPhaseDuration(state.focusPhase);
        state.focusRemaining = state.focusTotal;
        state.focusStatus = 'idle';
        ensureTicker();
        render();
    }

    function skipPhase() {
        if (state.focusPhase === 'focus')
            setFocusPhase('short_break');
        else
            setFocusPhase('focus');
    }

    function toggleFocusDisplayMode() {
        state.focusMode = state.focusMode === 'companion' ? 'integrated' : 'companion';
        if (state.focusMode === 'integrated' && state.focusStatus === 'idle') {
            state.focusStatus = 'running';
            ensureTicker();
        }
        showToast(`Focus display: ${state.focusMode === 'companion' ? 'Companion capsule' : 'Integrated in Island'}`);
        render();
    }

    function openFocusApp(triggerEl = null) {
        const candidate = triggerEl instanceof HTMLElement
            ? triggerEl
            : (document.activeElement instanceof HTMLElement ? document.activeElement : null);
        focusAppReturnTarget = candidate;
        state.expanded = false;
        state.editPillOpen = false;
        state.focusAppOpen = true;
        render();
    }

    function closeFocusApp() {
        const returnTarget = focusAppReturnTarget;
        focusAppReturnTarget = null;
        state.focusAppOpen = false;
        state.focusTagMenuOpen = false;
        render();
        restoreFocusSafely(returnTarget, dockFocusItem, islandCompactBtn, getActiveSceneTab());
    }

    function renderFocusTagDropdown(options = {}) {
        const {focusActive = false} = options;
        fappTagSelected.textContent = state.focusTag;
        fappTagDropdown.classList.toggle('is-open', state.focusTagMenuOpen);
        fappTagTrigger.setAttribute('aria-expanded', String(state.focusTagMenuOpen));
        fappTagMenu.hidden = !state.focusTagMenuOpen;
        if (!state.focusTagMenuOpen)
            return;

        fappTagList.textContent = '';
        const activeIndex = Math.max(0, state.focusTags.indexOf(state.focusTag));
        const items = [];

        state.focusTags.forEach((tag, index) => {
            const isActive = tag === state.focusTag;
            const item = document.createElement('button');
            item.type = 'button';
            item.setAttribute('role', 'option');
            item.className = `fapp-dropdown-item${isActive ? ' is-active' : ''}`;
            item.setAttribute('aria-selected', String(isActive));
            item.setAttribute('tabindex', index === activeIndex ? '0' : '-1');

            const label = document.createElement('span');
            label.textContent = tag;
            item.appendChild(label);

            if (isActive) {
                const check = document.createElement('span');
                check.className = 'fapp-dropdown-check';
                check.setAttribute('aria-hidden', 'true');
                replaceWithSvgMarkup(check, '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5l3 3 6-6.5"/></svg>');
                item.appendChild(check);
            }

            const selectTag = restoreFocus => {
                state.focusTag = tag;
                state.focusTagMenuOpen = false;
                render();
                if (restoreFocus)
                    restoreFocusSafely(fappTagTrigger, fappCloseBtn);
            };

            item.addEventListener('click', event => {
                event.stopPropagation();
                selectTag(event.detail === 0);
            });
            item.addEventListener('keydown', event => {
                let nextIndex = -1;
                if (event.key === 'ArrowDown')
                    nextIndex = (index + 1) % items.length;
                else if (event.key === 'ArrowUp')
                    nextIndex = (index - 1 + items.length) % items.length;
                else if (event.key === 'Home')
                    nextIndex = 0;
                else if (event.key === 'End')
                    nextIndex = items.length - 1;

                if (nextIndex >= 0) {
                    event.preventDefault();
                    event.stopPropagation();
                    items.forEach((el, idx) => el.setAttribute('tabindex', idx === nextIndex ? '0' : '-1'));
                    items[nextIndex].focus();
                    return;
                }

                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    event.stopPropagation();
                    selectTag(true);
                }
            });

            items.push(item);
            fappTagList.appendChild(item);
        });

        if (focusActive && items[activeIndex])
            items[activeIndex].focus();
    }

    function addCustomFocusTag() {
        const raw = fappTagNewInput.value.trim();
        if (!raw)
            return;
        const existing = state.focusTags.find(t => t.toLowerCase() === raw.toLowerCase());
        if (existing) {
            state.focusTag = existing;
        } else {
            state.focusTags.push(raw);
            state.focusTag = raw;
            showToast(`Added tag "${raw}"`);
        }
        fappTagNewInput.value = '';
        state.focusTagMenuOpen = false;
        render();
    }

    function bindEvents() {
        capsuleOpenBtn.addEventListener('click', () => openFocusApp(capsuleOpenBtn));
        expandedOpenFocusAppBtn.addEventListener('click', () => openFocusApp(expandedOpenFocusAppBtn));
        dockFocusItem.addEventListener('click', () => openFocusApp(dockFocusItem));
        fappCloseBtn.addEventListener('click', closeFocusApp);

        const fappTabsList = [
            {el: fappTabTimer, tab: 'timer'},
            {el: fappTabStats, tab: 'stats'},
        ];
        for (const entry of fappTabsList) {
            entry.el.addEventListener('click', () => {
                state.focusAppTab = entry.tab;
                if (entry.tab === 'stats')
                    state.focusTagMenuOpen = false;
                render();
            });
            entry.el.addEventListener('keydown', event => {
                const index = fappTabsList.indexOf(entry);
                let nextIndex = -1;
                if (event.key === 'ArrowRight')
                    nextIndex = (index + 1) % fappTabsList.length;
                else if (event.key === 'ArrowLeft')
                    nextIndex = (index - 1 + fappTabsList.length) % fappTabsList.length;
                else if (event.key === 'Home')
                    nextIndex = 0;
                else if (event.key === 'End')
                    nextIndex = fappTabsList.length - 1;

                if (nextIndex >= 0) {
                    event.preventDefault();
                    const next = fappTabsList[nextIndex];
                    state.focusAppTab = next.tab;
                    if (next.tab === 'stats')
                        state.focusTagMenuOpen = false;
                    render();
                    next.el.focus();
                }
            });
        }

        fappToggleBtn.addEventListener('click', toggleFocus);
        fappResetBtn.addEventListener('click', resetFocus);
        fappSkipBtn.addEventListener('click', skipPhase);
        for (const btn of fappPhaseBtns)
            btn.addEventListener('click', () => setFocusPhase(btn.dataset.fphase));

        fappTagTrigger.addEventListener('click', event => {
            event.stopPropagation();
            const isKeyboard = event.detail === 0;
            state.focusTagMenuOpen = !state.focusTagMenuOpen;
            render();
            if (state.focusTagMenuOpen && isKeyboard)
                renderFocusTagDropdown({focusActive: true});
        });
        fappTagTrigger.addEventListener('keydown', event => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                event.stopPropagation();
                state.focusTagMenuOpen = true;
                render();
                renderFocusTagDropdown({focusActive: true});
            }
        });
        fappTagMenu.addEventListener('click', event => {
            event.stopPropagation();
        });
        fappTagAddBtn.addEventListener('click', event => {
            event.stopPropagation();
            addCustomFocusTag();
        });
        fappTagNewInput.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                addCustomFocusTag();
            }
        });
        for (const btn of fappAudioBtns) {
            btn.addEventListener('click', () => {
                state.focusAudio = btn.dataset.faudio;
                showToast(state.focusAudio === 'Off' ? 'Ambient sound stopped' : `Playing ${state.focusAudio}`);
                render();
            });
        }

        capsuleToggleBtn.addEventListener('click', toggleFocus);
        capsuleSkipBtn.addEventListener('click', skipPhase);
        expandedFocusToggle.addEventListener('click', toggleFocus);
        expandedFocusSkip.addEventListener('click', skipPhase);
        expandedFocusMode.addEventListener('click', toggleFocusDisplayMode);
    }

    return {
        renderFocusTick,
        renderFocusTagDropdown,
        skipPhase,
        openFocusApp,
        closeFocusApp,
        bindEvents,
    };
}
