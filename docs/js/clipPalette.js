/**
 * docs/js/clipPalette.js
 *
 * Interactive Nomon Clip clipboard palette preview with search, category
 * filters, incognito pause, pinning, deletion, and roving-tabindex navigation.
 */

import {replaceWithSvgMarkup} from './domHelpers.js?v=15';

function kindIconSvg(kind) {
    if (kind === 'link')
        return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M6.5 9.5l3-3M5 11.5l-1 1a2.5 2.5 0 0 1-3.5-3.5l2-2A2.5 2.5 0 0 1 6 7M11 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-2 2A2.5 2.5 0 0 1 10 9"/></svg>';
    if (kind === 'image')
        return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2" y="2.5" width="12" height="11" rx="2"/><circle cx="5.5" cy="6" r="1.1"/><path d="M2.5 11.5l3.2-3 2.8 2.4 2.2-1.8 2.8 2.4"/></svg>';
    return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3 4h10M3 8h10M3 12h6.5"/></svg>';
}

export function createClipPaletteController({state, initialEntries, elements, showToast, render}) {
    const {
        clipSearchInput,
        clipIncognitoBtn,
        clipClearBtn,
        clipList,
        clipFilterBtns,
    } = elements;

    let clipEntries = initialEntries.map(entry => ({...entry}));

    function renderClipList(options = {}) {
        const {focusTarget = null} = options;
        const q = state.clipQuery.trim().toLowerCase();
        const filtered = clipEntries.filter(item => {
            if (state.clipFilter === 'pinned' && !item.pinned)
                return false;
            if (state.clipFilter !== 'all' && state.clipFilter !== 'pinned' && item.kind !== state.clipFilter)
                return false;
            if (q && !item.text.toLowerCase().includes(q) && !item.meta.toLowerCase().includes(q))
                return false;
            return true;
        });

        clipList.textContent = '';
        if (filtered.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'clip-empty';
            const hasFilter = state.clipFilter !== 'all' || q.length > 0;
            empty.textContent = hasFilter ? 'No matching entries' : 'No clipboard entries yet';
            clipList.appendChild(empty);
            if (focusTarget)
                clipSearchInput.focus();
            return;
        }

        const activeId = filtered.some(item => item.id === state.selectedClipId)
            ? state.selectedClipId
            : filtered[0].id;

        const togglePin = (item, index, nextFocusTarget) => {
            item.pinned = !item.pinned;
            item.meta = item.pinned
                ? `Pinned · ${item.meta.replace(/^Pinned · /, '')}`
                : item.meta.replace(/^Pinned · /, '');
            let target = nextFocusTarget;
            if (target && state.clipFilter === 'pinned' && !item.pinned) {
                const adjacent = filtered[index + 1] || filtered[index - 1] || null;
                target = adjacent ? {kind: 'select', id: adjacent.id} : {kind: 'search'};
            }
            renderClipList(target ? {focusTarget: target} : {});
        };

        const removeItem = (item, index, restoreFocus) => {
            const adjacent = filtered[index + 1] || filtered[index - 1] || null;
            clipEntries = clipEntries.filter(e => e.id !== item.id);
            if (state.selectedClipId === item.id)
                state.selectedClipId = adjacent ? adjacent.id : null;
            const nextFocus = restoreFocus
                ? (adjacent ? {kind: 'select', id: adjacent.id} : {kind: 'search'})
                : null;
            renderClipList(nextFocus ? {focusTarget: nextFocus} : {});
        };

        let focusEl = null;

        filtered.forEach((item, index) => {
            const isSelected = item.id === state.selectedClipId;
            const row = document.createElement('div');
            row.className = `clip-row${isSelected ? ' is-selected' : ''}`;
            row.setAttribute('role', 'listitem');

            const selectBtn = document.createElement('button');
            selectBtn.type = 'button';
            selectBtn.className = 'clip-row-select';
            selectBtn.setAttribute('aria-pressed', String(isSelected));
            selectBtn.setAttribute('tabindex', item.id === activeId ? '0' : '-1');
            selectBtn.dataset.clipId = String(item.id);

            if (index < 9) {
                const badge = document.createElement('span');
                badge.className = 'clip-num-badge';
                badge.setAttribute('aria-hidden', 'true');
                badge.title = `Ctrl+${index + 1} to quick-select`;
                badge.textContent = String(index + 1);
                selectBtn.appendChild(badge);
            }

            if (item.kind === 'color') {
                const swatch = document.createElement('span');
                swatch.className = 'clip-swatch';
                swatch.style.backgroundColor = item.color;
                selectBtn.appendChild(swatch);
            } else if (item.kind === 'image') {
                const thumb = document.createElement('span');
                thumb.className = 'clip-thumb';
                thumb.setAttribute('aria-hidden', 'true');
                selectBtn.appendChild(thumb);
            } else {
                const icon = document.createElement('span');
                icon.className = 'clip-lead-icon';
                replaceWithSvgMarkup(icon, kindIconSvg(item.kind));
                selectBtn.appendChild(icon);
            }

            const textWrap = document.createElement('span');
            textWrap.className = 'clip-text';
            const preview = document.createElement('span');
            preview.className = 'clip-preview';
            preview.textContent = item.text;
            const meta = document.createElement('span');
            meta.className = 'clip-meta';
            meta.textContent = item.meta;
            textWrap.appendChild(preview);
            textWrap.appendChild(meta);
            selectBtn.appendChild(textWrap);

            selectBtn.addEventListener('click', event => {
                event.stopPropagation();
                const isKeyboard = event.detail === 0;
                state.selectedClipId = item.id;
                renderClipList(isKeyboard ? {focusTarget: {kind: 'select', id: item.id}} : {});
                showToast(`Copied "${item.text}"`);
            });
            selectBtn.addEventListener('keydown', event => {
                let nextIndex = -1;
                if (event.key === 'ArrowDown')
                    nextIndex = (index + 1) % filtered.length;
                else if (event.key === 'ArrowUp')
                    nextIndex = (index - 1 + filtered.length) % filtered.length;
                else if (event.key === 'Home')
                    nextIndex = 0;
                else if (event.key === 'End')
                    nextIndex = filtered.length - 1;

                if (nextIndex >= 0) {
                    event.preventDefault();
                    const nextItem = filtered[nextIndex];
                    state.selectedClipId = nextItem.id;
                    renderClipList({focusTarget: {kind: 'select', id: nextItem.id}});
                    return;
                }

                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    state.selectedClipId = item.id;
                    renderClipList({focusTarget: {kind: 'select', id: item.id}});
                    showToast(`Copied "${item.text}"`);
                    return;
                }

                if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'p') {
                    event.preventDefault();
                    state.selectedClipId = item.id;
                    togglePin(item, index, {kind: 'select', id: item.id});
                    return;
                }

                if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key === 'Delete') {
                    event.preventDefault();
                    removeItem(item, index, true);
                    return;
                }

                if ((event.ctrlKey || event.metaKey) && !event.altKey && /^[1-9]$/.test(event.key)) {
                    const targetItem = filtered[Number(event.key) - 1];
                    if (targetItem) {
                        event.preventDefault();
                        state.selectedClipId = targetItem.id;
                        renderClipList({focusTarget: {kind: 'select', id: targetItem.id}});
                        showToast(`Copied "${targetItem.text}"`);
                    }
                }
            });
            row.appendChild(selectBtn);

            const pinBtn = document.createElement('button');
            pinBtn.type = 'button';
            pinBtn.className = `clip-row-btn${item.pinned ? ' is-pinned' : ''}`;
            pinBtn.title = item.pinned ? 'Unpin' : 'Pin';
            pinBtn.setAttribute('aria-label', item.pinned ? 'Unpin entry' : 'Pin entry');
            pinBtn.setAttribute('aria-pressed', String(item.pinned));
            replaceWithSvgMarkup(pinBtn, '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9.5 2.5l4 4-3 1-3 3-1 3-3-3 3-1 3-3z"/></svg>');
            pinBtn.addEventListener('click', event => {
                event.stopPropagation();
                const isKeyboard = event.detail === 0;
                togglePin(item, index, isKeyboard ? {kind: 'pin', id: item.id} : null);
            });
            row.appendChild(pinBtn);

            if (item.kind === 'image') {
                const expBtn = document.createElement('button');
                expBtn.type = 'button';
                expBtn.className = 'clip-row-btn';
                expBtn.title = 'Export image';
                expBtn.setAttribute('aria-label', 'Export image');
                replaceWithSvgMarkup(expBtn, '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M8 2.5v7.5M5 7l3 3 3-3M2.5 12.5h11"/></svg>');
                expBtn.addEventListener('click', event => {
                    event.stopPropagation();
                    showToast(`Exported ${item.text}`);
                });
                row.appendChild(expBtn);
            }

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'clip-row-btn';
            delBtn.title = 'Delete';
            delBtn.setAttribute('aria-label', 'Delete entry');
            delBtn.textContent = '×';
            delBtn.addEventListener('click', event => {
                event.stopPropagation();
                const isKeyboard = event.detail === 0;
                removeItem(item, index, isKeyboard);
            });
            row.appendChild(delBtn);

            row.addEventListener('click', event => {
                if (event.target !== row)
                    return;
                state.selectedClipId = item.id;
                renderClipList();
                showToast(`Copied "${item.text}"`);
            });

            clipList.appendChild(row);

            if (focusTarget?.kind === 'select' && focusTarget.id === item.id)
                focusEl = selectBtn;
            else if (focusTarget?.kind === 'pin' && focusTarget.id === item.id)
                focusEl = pinBtn;
        });

        if (focusTarget) {
            if (focusEl)
                focusEl.focus();
            else if (focusTarget.kind === 'search')
                clipSearchInput.focus();
            else
                (clipList.querySelector('.clip-row-select[tabindex="0"]') || clipSearchInput).focus();
        }
    }

    function bindEvents() {
        clipSearchInput.addEventListener('input', () => {
            state.clipQuery = clipSearchInput.value;
            renderClipList();
        });
        clipIncognitoBtn.addEventListener('click', () => {
            state.clipIncognito = !state.clipIncognito;
            render();
        });
        clipClearBtn.addEventListener('click', () => {
            clipEntries = clipEntries.filter(e => e.pinned);
            renderClipList();
            showToast('Cleared unpinned entries');
        });
        for (const btn of clipFilterBtns) {
            btn.addEventListener('click', () => {
                state.clipFilter = btn.dataset.clipFilter;
                for (const other of clipFilterBtns) {
                    const active = other === btn;
                    other.classList.toggle('is-active', active);
                    other.setAttribute('aria-pressed', String(active));
                }
                renderClipList();
            });
        }
    }

    return {renderClipList, bindEvents};
}
