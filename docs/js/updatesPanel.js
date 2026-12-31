/**
 * docs/js/updatesPanel.js
 *
 * Fetches and renders public changelog entries from docs/updates.json into the
 * #updatesList aside using safe textContent and SVG DOM construction.
 */

import {SVG_NS} from './presets.js?v=17';

const UPDATES_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const UPDATES_INITIAL_BATCH = 12;
const UPDATES_SCROLL_BATCH = 12;
const UPDATES_SCROLL_THRESHOLD_PX = 120;

const scrollCleanupMap = new WeakMap();
const renderTokenMap = new WeakMap();

function cleanupScrollListener(container) {
    const cleanup = scrollCleanupMap.get(container);
    if (cleanup) {
        cleanup();
        scrollCleanupMap.delete(container);
    }
}

function normalizeUpdateEntries(entries) {
    if (!Array.isArray(entries))
        return [];
    const validEntries = [];
    for (const entry of entries) {
        if (!entry || typeof entry !== 'object')
            continue;
        const title = typeof entry.title === 'string' ? entry.title.trim() : '';
        const description = typeof entry.description === 'string' ? entry.description.trim() : '';
        if (!title || !description)
            continue;
        validEntries.push({
            title,
            description,
            rawDate: String(entry.date || '').trim(),
            formattedDate: formatUpdateDate(entry.date),
            starred: entry.starred === true,
        });
    }
    return validEntries;
}

function sanitizeArchiveUrl(rawUrl) {
    if (typeof rawUrl !== 'string')
        return '';
    const trimmed = rawUrl.trim();
    if (!trimmed || !trimmed.startsWith('./') || trimmed.includes('..') || /^(?:https?:)?\/\//i.test(trimmed))
        return '';
    return trimmed;
}

function createUpdateItem(entry, rank) {
    const isStarred = entry.starred === true;
    const li = document.createElement('li');
    const itemClasses = ['update-item'];
    if (rank <= 5)
        itemClasses.push(`is-recent-${rank}`);
    if (isStarred)
        itemClasses.push('is-starred');
    li.className = itemClasses.join(' ');

    const head = document.createElement('div');
    head.className = 'update-head';

    const titleEl = document.createElement('span');
    titleEl.className = 'update-title';
    const titleText = document.createElement('span');
    titleText.className = 'update-title-text';
    titleText.textContent = entry.title;
    titleEl.appendChild(titleText);

    if (isStarred) {
        const starSvg = document.createElementNS(SVG_NS, 'svg');
        starSvg.setAttribute('class', 'update-star');
        starSvg.setAttribute('width', '11');
        starSvg.setAttribute('height', '11');
        starSvg.setAttribute('viewBox', '0 0 16 16');
        starSvg.setAttribute('fill', 'currentColor');
        starSvg.setAttribute('role', 'img');
        starSvg.setAttribute('aria-label', 'Featured update');
        const starPath = document.createElementNS(SVG_NS, 'path');
        starPath.setAttribute('d', 'M8 1.5l1.95 4.05 4.45.62-3.23 3.12.78 4.43L8 11.6l-3.95 2.12.78-4.43L1.6 6.17l4.45-.62L8 1.5z');
        starSvg.appendChild(starPath);
        titleEl.appendChild(starSvg);
    }
    head.appendChild(titleEl);

    if (entry.formattedDate) {
        const timeEl = document.createElement('time');
        timeEl.className = 'update-date';
        timeEl.setAttribute('datetime', entry.rawDate);
        timeEl.textContent = entry.formattedDate;
        head.appendChild(timeEl);
    }

    const descEl = document.createElement('p');
    descEl.className = 'update-desc';
    descEl.textContent = entry.description;

    li.appendChild(head);
    li.appendChild(descEl);
    return li;
}

export function formatUpdateDate(isoDate) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || '').trim());
    if (!match)
        return '';
    const year = Number(match[1]);
    const monthIndex = Number(match[2]) - 1;
    const day = Number(match[3]);
    const monthName = UPDATES_MONTHS[monthIndex];
    if (!monthName || day < 1 || day > 31)
        return '';
    return `${monthName} ${day}, ${year}`;
}

export function renderUpdatesMessage(container, message) {
    cleanupScrollListener(container);
    renderTokenMap.set(container, (renderTokenMap.get(container) || 0) + 1);
    container.textContent = '';
    const li = document.createElement('li');
    li.className = 'updates-empty';
    li.textContent = message;
    container.appendChild(li);
}

export function renderUpdatesList(container, payload) {
    cleanupScrollListener(container);
    const renderToken = (renderTokenMap.get(container) || 0) + 1;
    renderTokenMap.set(container, renderToken);

    const isSummaryObject = Boolean(payload && typeof payload === 'object' && !Array.isArray(payload));
    const rawEntries = Array.isArray(payload)
        ? payload
        : (isSummaryObject && Array.isArray(payload.entries) ? payload.entries : null);

    if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
        renderUpdatesMessage(container, 'No updates yet.');
        return;
    }

    const loadedEntries = normalizeUpdateEntries(rawEntries);
    if (loadedEntries.length === 0) {
        renderUpdatesMessage(container, 'No updates yet.');
        return;
    }

    let totalCount = isSummaryObject && Number.isInteger(payload.totalCount) && payload.totalCount >= loadedEntries.length
        ? payload.totalCount
        : loadedEntries.length;
    const archiveUrl = isSummaryObject && totalCount > loadedEntries.length
        ? sanitizeArchiveUrl(payload.archiveUrl)
        : '';
    if (!archiveUrl && totalCount > loadedEntries.length)
        totalCount = loadedEntries.length;

    let archiveLoaded = !archiveUrl;
    let archivePromise = null;
    let archiveError = false;

    container.textContent = '';
    const statusEl = container.parentElement?.querySelector('#updatesStatus') || document.getElementById('updatesStatus');
    let renderedCount = 0;
    let moreRow = null;
    let moreBtn = null;

    const getEffectiveTotal = () => Math.max(totalCount, loadedEntries.length);

    const updateMoreControl = (firstNewItem = null, moveFocusOnFinal = false) => {
        const remaining = getEffectiveTotal() - renderedCount;
        if (remaining <= 0) {
            if (moreRow) {
                if (moveFocusOnFinal && firstNewItem) {
                    firstNewItem.setAttribute('tabindex', '-1');
                    firstNewItem.focus();
                }
                moreRow.remove();
                moreRow = null;
                moreBtn = null;
            }
            cleanupScrollListener(container);
            return;
        }
        if (!moreRow) {
            moreRow = document.createElement('li');
            moreRow.className = 'updates-more-row';
            moreBtn = document.createElement('button');
            moreBtn.type = 'button';
            moreBtn.className = 'updates-more-btn';
            moreBtn.addEventListener('click', event => {
                const isKeyboard = event.detail === 0 || document.activeElement === moreBtn;
                requestMoreUpdates(UPDATES_SCROLL_BATCH, {moveFocusOnFinal: isKeyboard});
            });
            moreRow.appendChild(moreBtn);
            container.appendChild(moreRow);
        }
        if (archivePromise) {
            moreBtn.disabled = true;
            moreBtn.setAttribute('aria-busy', 'true');
            moreBtn.classList.remove('is-error');
            moreBtn.textContent = 'Loading older updates…';
        } else if (archiveError) {
            moreBtn.disabled = false;
            moreBtn.setAttribute('aria-busy', 'false');
            moreBtn.classList.add('is-error');
            moreBtn.textContent = `Retry loading older updates (${remaining} remaining)`;
        } else {
            moreBtn.disabled = false;
            moreBtn.setAttribute('aria-busy', 'false');
            moreBtn.classList.remove('is-error');
            moreBtn.textContent = `Show more updates (${remaining} remaining)`;
        }
    };

    const appendBatch = (batchSize, options = {}) => {
        const {moveFocusOnFinal = false} = options;
        const limit = Math.min(renderedCount + batchSize, loadedEntries.length);
        if (limit <= renderedCount) {
            updateMoreControl(null, false);
            return;
        }
        const isInitial = renderedCount === 0;
        const addedCount = limit - renderedCount;
        const fragment = document.createDocumentFragment();
        let firstNewItem = null;
        for (let i = renderedCount; i < limit; i++) {
            const item = createUpdateItem(loadedEntries[i], i + 1);
            if (!firstNewItem)
                firstNewItem = item;
            fragment.appendChild(item);
        }
        renderedCount = limit;
        if (moreRow)
            container.insertBefore(fragment, moreRow);
        else
            container.appendChild(fragment);
        updateMoreControl(firstNewItem, moveFocusOnFinal);
        if (!isInitial && statusEl)
            statusEl.textContent = `Loaded ${addedCount} more updates. Showing ${renderedCount} of ${getEffectiveTotal()}.`;
    };

    const ensureArchiveLoaded = () => {
        if (archiveLoaded || !archiveUrl)
            return Promise.resolve(true);
        if (archivePromise)
            return archivePromise;

        archiveError = false;
        archivePromise = (async () => {
            const response = await fetch(archiveUrl);
            if (!response.ok)
                throw new Error(`HTTP ${response.status}`);
            const archiveData = await response.json();
            if (!Array.isArray(archiveData))
                throw new Error('Invalid archive payload');
            const normalizedArchive = normalizeUpdateEntries(archiveData);
            loadedEntries.push(...normalizedArchive);
            totalCount = loadedEntries.length;
            archiveLoaded = true;
            return true;
        })();
        updateMoreControl();
        return archivePromise;
    };

    const requestMoreUpdates = (batchSize, options = {}) => {
        if (renderedCount < loadedEntries.length) {
            appendBatch(batchSize, options);
            return;
        }
        if (archiveLoaded || !archiveUrl) {
            totalCount = loadedEntries.length;
            updateMoreControl(null, false);
            return;
        }
        ensureArchiveLoaded()
            .then(() => {
                archivePromise = null;
                if (renderTokenMap.get(container) !== renderToken)
                    return;
                appendBatch(batchSize, options);
            })
            .catch(() => {
                archivePromise = null;
                if (renderTokenMap.get(container) !== renderToken)
                    return;
                archiveError = true;
                updateMoreControl();
                if (statusEl)
                    statusEl.textContent = 'Could not load older updates. Activate the button to retry.';
            });
    };

    appendBatch(UPDATES_INITIAL_BATCH);

    if (renderedCount < getEffectiveTotal()) {
        const onScroll = () => {
            if (renderedCount >= getEffectiveTotal()) {
                cleanupScrollListener(container);
                return;
            }
            if (archivePromise || archiveError)
                return;
            const remainingScroll = container.scrollHeight - container.scrollTop - container.clientHeight;
            if (remainingScroll <= UPDATES_SCROLL_THRESHOLD_PX)
                requestMoreUpdates(UPDATES_SCROLL_BATCH, {moveFocusOnFinal: false});
        };
        container.addEventListener('scroll', onScroll, {passive: true});
        scrollCleanupMap.set(container, () => container.removeEventListener('scroll', onScroll));
    }
}

export async function loadUpdates() {
    const container = document.getElementById('updatesList');
    if (!container)
        return;

    try {
        const response = await fetch('./updates.json');
        if (!response.ok)
            throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        renderUpdatesList(container, data);
    } catch {
        renderUpdatesMessage(container, 'Updates unavailable.');
    }
}
