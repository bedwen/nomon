/**
 * docs/js/updatesPanel.js
 *
 * Fetches and renders public changelog entries from docs/updates.json into the
 * #updatesList aside using safe textContent and SVG DOM construction.
 */

import {SVG_NS} from './presets.js';

const UPDATES_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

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
    container.textContent = '';
    const li = document.createElement('li');
    li.className = 'updates-empty';
    li.textContent = message;
    container.appendChild(li);
}

export function renderUpdatesList(container, entries) {
    if (!Array.isArray(entries) || entries.length === 0) {
        renderUpdatesMessage(container, 'No updates yet.');
        return;
    }

    container.textContent = '';
    let rendered = 0;

    for (const entry of entries) {
        if (!entry || typeof entry !== 'object')
            continue;
        const title = typeof entry.title === 'string' ? entry.title.trim() : '';
        const description = typeof entry.description === 'string' ? entry.description.trim() : '';
        const formattedDate = formatUpdateDate(entry.date);
        if (!title || !description)
            continue;

        rendered += 1;
        const isStarred = entry.starred === true;
        const li = document.createElement('li');
        const itemClasses = ['update-item'];
        if (rendered <= 5)
            itemClasses.push(`is-recent-${rendered}`);
        if (isStarred)
            itemClasses.push('is-starred');
        li.className = itemClasses.join(' ');

        const head = document.createElement('div');
        head.className = 'update-head';

        const titleEl = document.createElement('span');
        titleEl.className = 'update-title';
        const titleText = document.createElement('span');
        titleText.className = 'update-title-text';
        titleText.textContent = title;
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

        if (formattedDate) {
            const timeEl = document.createElement('time');
            timeEl.className = 'update-date';
            timeEl.setAttribute('datetime', String(entry.date).trim());
            timeEl.textContent = formattedDate;
            head.appendChild(timeEl);
        }

        const descEl = document.createElement('p');
        descEl.className = 'update-desc';
        descEl.textContent = description;

        li.appendChild(head);
        li.appendChild(descEl);
        container.appendChild(li);
    }

    if (rendered === 0)
        renderUpdatesMessage(container, 'No updates yet.');
}

export async function loadUpdates() {
    const container = document.getElementById('updatesList');
    if (!container)
        return;

    try {
        const response = await fetch('./updates.json', {cache: 'no-cache'});
        if (!response.ok)
            throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        renderUpdatesList(container, data);
    } catch {
        renderUpdatesMessage(container, 'Updates unavailable.');
    }
}
