/**
 * docs/js/radialWheel.js
 *
 * Interactive SVG annular radial wheel preview matching extensions/file/
 * 456×456 geometry, outer sub-arcs, and keyboard/ARIA accessibility.
 */

import {FILE_SLICES, SVG_NS} from './presets.js?v=17';

const CX = 228;
const CY = 228;

export function polar(r, angle) {
    return [CX + r * Math.cos(angle), CY + r * Math.sin(angle)];
}

export function wedgePath(rIn, rOut, a0, a1) {
    const [x0, y0] = polar(rOut, a0);
    const [x1, y1] = polar(rOut, a1);
    const [x2, y2] = polar(rIn, a1);
    const [x3, y3] = polar(rIn, a0);
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rOut} ${rOut} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} L ${x2.toFixed(2)} ${y2.toFixed(2)} A ${rIn} ${rIn} 0 ${large} 0 ${x3.toFixed(2)} ${y3.toFixed(2)} Z`;
}

export function createRadialWheelController({state, radialSvg, radialHubSub, showToast}) {
    let radialHubTimer = 0;
    let innerRingGroup = null;
    let subRingGroup = null;
    const sliceEntries = new Map();
    let renderedSubParentId = undefined;

    function renderRadialWheel(options = {}) {
        const {focusTarget = null} = options;
        const count = FILE_SLICES.length;
        const step = (Math.PI * 2) / count;
        const startBase = -Math.PI / 2;
        const halfGap = 0.02;

        const triggerSliceAction = slice => {
            showToast(`${slice.label} applied to sample-image.png`);
            radialHubSub.textContent = `${slice.label} complete`;
            window.clearTimeout(radialHubTimer);
            radialHubTimer = window.setTimeout(() => {
                radialHubSub.textContent = 'Esc to cancel';
            }, 1200);
        };

        const triggerSubAction = (slice, subLabel) => {
            radialHubSub.textContent = 'Processing…';
            showToast(`${slice.label} → ${subLabel} saved as sample-image_edited`);
            window.clearTimeout(radialHubTimer);
            radialHubTimer = window.setTimeout(() => {
                radialHubSub.textContent = 'Esc to cancel';
            }, 1000);
        };

        if (!innerRingGroup || !subRingGroup || !radialSvg.contains(innerRingGroup) || !radialSvg.contains(subRingGroup)) {
            radialSvg.textContent = '';
            sliceEntries.clear();
            renderedSubParentId = undefined;

            innerRingGroup = document.createElementNS(SVG_NS, 'g');
            innerRingGroup.setAttribute('class', 'radial-inner-ring');
            subRingGroup = document.createElementNS(SVG_NS, 'g');
            subRingGroup.setAttribute('class', 'radial-sub-ring');

            FILE_SLICES.forEach((slice, i) => {
                const a0 = startBase + i * step + halfGap;
                const a1 = startBase + (i + 1) * step - halfGap;
                const mid = (a0 + a1) / 2;

                const g = document.createElementNS(SVG_NS, 'g');
                g.setAttribute('class', 'radial-slice');
                g.setAttribute('tabindex', '0');
                g.setAttribute('role', 'button');
                g.setAttribute('data-radial-id', slice.id);
                g.setAttribute('aria-label', slice.subs ? `${slice.label} options` : `${slice.label} sample-image.png`);
                if (slice.subs)
                    g.setAttribute('aria-expanded', 'false');

                const path = document.createElementNS(SVG_NS, 'path');
                path.setAttribute('d', wedgePath(38, 129, a0, a1));
                g.appendChild(path);

                const [tx, ty] = polar(88, mid);
                const text = document.createElementNS(SVG_NS, 'text');
                text.setAttribute('x', tx.toFixed(1));
                text.setAttribute('y', ty.toFixed(1));
                text.setAttribute('text-anchor', 'middle');
                text.setAttribute('dominant-baseline', 'central');
                text.textContent = slice.label;
                g.appendChild(text);

                if (slice.subs) {
                    const [dx, dy] = polar(120, mid);
                    const dot = document.createElementNS(SVG_NS, 'circle');
                    dot.setAttribute('class', 'radial-subdot');
                    dot.setAttribute('cx', dx.toFixed(1));
                    dot.setAttribute('cy', dy.toFixed(1));
                    dot.setAttribute('r', '2.2');
                    g.appendChild(dot);
                }

                g.addEventListener('mouseenter', () => {
                    if (slice.subs && state.activeRadialParent !== slice.id) {
                        state.activeRadialParent = slice.id;
                        renderRadialWheel();
                    }
                });
                g.addEventListener('click', event => {
                    event.stopPropagation();
                    if (slice.subs) {
                        const isOpen = state.activeRadialParent === slice.id;
                        state.activeRadialParent = isOpen ? null : slice.id;
                        renderRadialWheel();
                    } else {
                        triggerSliceAction(slice);
                    }
                });
                g.addEventListener('keydown', event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        event.stopPropagation();
                        if (slice.subs) {
                            const isOpen = state.activeRadialParent === slice.id;
                            state.activeRadialParent = isOpen ? null : slice.id;
                            renderRadialWheel({focusTarget: {kind: 'slice', id: slice.id}});
                        } else {
                            triggerSliceAction(slice);
                        }
                    } else if (event.key === 'Escape' && state.activeRadialParent !== null) {
                        event.preventDefault();
                        event.stopPropagation();
                        const parentId = state.activeRadialParent;
                        state.activeRadialParent = null;
                        renderRadialWheel({focusTarget: {kind: 'slice', id: parentId}});
                    }
                });

                innerRingGroup.appendChild(g);
                sliceEntries.set(slice.id, {g, slice, mid});
            });

            radialSvg.appendChild(innerRingGroup);
            radialSvg.appendChild(subRingGroup);
        }

        let activeEntry = null;
        for (const entry of sliceEntries.values()) {
            const isParentOpen = state.activeRadialParent === entry.slice.id;
            entry.g.classList.toggle('is-parent-open', isParentOpen);
            if (entry.slice.subs)
                entry.g.setAttribute('aria-expanded', String(isParentOpen));
            if (isParentOpen && entry.slice.subs)
                activeEntry = entry;
        }

        const nextSubParentId = activeEntry ? activeEntry.slice.id : null;
        if (renderedSubParentId !== nextSubParentId) {
            renderedSubParentId = nextSubParentId;
            subRingGroup.textContent = '';

            // Outer sub-arc ring (r=140–204)
            if (activeEntry) {
                const {slice, mid} = activeEntry;
                const subSpan = Math.min(Math.PI / 5.4, (Math.PI * 0.92) / slice.subs.length);
                const subGap = 0.032;
                const totalSpan = slice.subs.length * subSpan;
                const subStart = mid - totalSpan / 2;

                slice.subs.forEach((subLabel, j) => {
                    const sa0 = subStart + j * subSpan + subGap / 2;
                    const sa1 = subStart + (j + 1) * subSpan - subGap / 2;
                    const smid = (sa0 + sa1) / 2;

                    const sg = document.createElementNS(SVG_NS, 'g');
                    sg.setAttribute('class', 'radial-sub');
                    sg.setAttribute('tabindex', '0');
                    sg.setAttribute('role', 'button');
                    sg.setAttribute('data-radial-parent', slice.id);
                    sg.setAttribute('data-radial-sub', subLabel);
                    sg.setAttribute('aria-label', `${slice.label}: ${subLabel}`);

                    const sp = document.createElementNS(SVG_NS, 'path');
                    sp.setAttribute('d', wedgePath(140, 204, sa0, sa1));
                    sg.appendChild(sp);

                    const [stx, sty] = polar(172, smid);
                    const st = document.createElementNS(SVG_NS, 'text');
                    st.setAttribute('x', stx.toFixed(1));
                    st.setAttribute('y', sty.toFixed(1));
                    st.setAttribute('text-anchor', 'middle');
                    st.setAttribute('dominant-baseline', 'central');
                    st.textContent = subLabel;
                    sg.appendChild(st);

                    sg.addEventListener('click', event => {
                        event.stopPropagation();
                        triggerSubAction(slice, subLabel);
                    });
                    sg.addEventListener('keydown', event => {
                        if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            event.stopPropagation();
                            triggerSubAction(slice, subLabel);
                        } else if (event.key === 'Escape') {
                            event.preventDefault();
                            event.stopPropagation();
                            state.activeRadialParent = null;
                            renderRadialWheel({focusTarget: {kind: 'slice', id: slice.id}});
                        }
                    });
                    subRingGroup.appendChild(sg);
                });
            }
        }

        if (focusTarget?.kind === 'slice') {
            const targetEntry = sliceEntries.get(focusTarget.id);
            if (targetEntry)
                targetEntry.g.focus();
        }
    }

    return {renderRadialWheel};
}
