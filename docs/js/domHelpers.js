/**
 * docs/js/domHelpers.js
 *
 * Safe SVG DOM helpers, time formatting, overlay interactivity, focus
 * restoration, toast notifications, and clipboard copy button helpers.
 */

import {SVG_NS} from './presets.js?v=17';

const SVG_PARSER = new DOMParser();

export function replaceWithSvgMarkup(container, svgMarkup) {
    if (!container)
        return;
    const xml = svgMarkup.includes('xmlns=')
        ? svgMarkup
        : svgMarkup.replace(/^<svg\b/, `<svg xmlns="${SVG_NS}"`);
    const doc = SVG_PARSER.parseFromString(xml, 'image/svg+xml');
    const root = doc.documentElement;
    if (root && root.nodeName.toLowerCase() === 'svg')
        container.replaceChildren(document.importNode(root, true));
}

export function replaceSvgChildren(svgEl, innerMarkup) {
    if (!svgEl)
        return;
    const doc = SVG_PARSER.parseFromString(
        `<svg xmlns="${SVG_NS}">${innerMarkup}</svg>`,
        'image/svg+xml'
    );
    const root = doc.documentElement;
    if (root && root.nodeName.toLowerCase() === 'svg') {
        const nodes = Array.from(root.childNodes, node => document.importNode(node, true));
        svgEl.replaceChildren(...nodes);
    }
}

export function updateSvgIcon(container, iconState, innerMarkup, svgAttrs) {
    if (!container)
        return;
    let svg = container.querySelector('svg');
    if (container.dataset.iconState === iconState && svg)
        return;
    if (!svg) {
        svg = document.createElementNS(SVG_NS, 'svg');
        for (const [attr, value] of Object.entries(svgAttrs))
            svg.setAttribute(attr, value);
        container.textContent = '';
        container.appendChild(svg);
    }
    replaceSvgChildren(svg, innerMarkup);
    container.dataset.iconState = iconState;
}

export function formatMMSS(totalSec) {
    const safe = Math.max(0, Math.round(totalSec));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function setOverlayInteractivity(el, open) {
    el.setAttribute('aria-hidden', String(!open));
    if (open)
        el.removeAttribute('inert');
    else
        el.setAttribute('inert', '');
}

export function isFocusableCandidate(el, isExpanded = false) {
    if (!el || typeof el.focus !== 'function' || !el.isConnected)
        return false;
    if (el.disabled || el.hidden)
        return false;
    if (el.closest('[inert]') || el.closest('[hidden]'))
        return false;
    if (el.closest('.island-expanded') && !isExpanded)
        return false;
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0)
        return false;
    return true;
}

export function createFocusRestorer(isIslandExpanded) {
    return function restoreFocusSafely(...candidates) {
        const expanded = typeof isIslandExpanded === 'function' ? Boolean(isIslandExpanded()) : false;
        for (const el of candidates) {
            if (isFocusableCandidate(el, expanded)) {
                el.focus();
                return el;
            }
        }
        return null;
    };
}

export function createToastController(stageToast) {
    let toastTimer = 0;

    return function showToast(message) {
        stageToast.textContent = message;
        stageToast.classList.add('is-visible');
        window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(() => {
            stageToast.classList.remove('is-visible');
        }, 1800);
    };
}

export function initCopyButtons() {
    const copyResetTimers = new WeakMap();
    for (const btn of document.querySelectorAll('[data-copy]')) {
        btn.dataset.originalLabel = btn.textContent;
        btn.addEventListener('click', async () => {
            if (btn.disabled)
                return;
            const text = btn.getAttribute('data-copy') || '';
            if (!text)
                return;
            const original = btn.dataset.originalLabel || 'Copy';
            const pendingTimer = copyResetTimers.get(btn);
            if (pendingTimer)
                window.clearTimeout(pendingTimer);
            try {
                await navigator.clipboard.writeText(text);
                btn.textContent = 'Copied';
                btn.classList.add('is-copied');
                const timerId = window.setTimeout(() => {
                    btn.textContent = original;
                    btn.classList.remove('is-copied');
                    copyResetTimers.delete(btn);
                }, 1400);
                copyResetTimers.set(btn, timerId);
            } catch {
                btn.textContent = 'Failed';
                btn.classList.remove('is-copied');
                const timerId = window.setTimeout(() => {
                    btn.textContent = original;
                    copyResetTimers.delete(btn);
                }, 1200);
                copyResetTimers.set(btn, timerId);
            }
        });
    }
}
