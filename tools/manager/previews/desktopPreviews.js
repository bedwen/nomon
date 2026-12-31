/**
 * tools/manager/previews/desktopPreviews.js
 *
 * Built-in pure Cairo mini GNOME desktop vector preview renderers for the
 * Nomon extension ecosystem, wired into an Open/Closed PreviewRegistry.
 */

import Cairo from 'cairo';

import {PreviewRegistry} from '../logic/previewRegistry.js';
import {
    drawDesktopBackdrop,
    drawMiniWindow,
    getPreviewPalette,
    roundedRectPath,
    setTokenColor,
} from './cairoHelpers.js';

/**
 * Renders the mini GNOME desktop preview for Nomon Island (island@nomon.local):
 * dark obsidian desktop, miniature floating window, bottom dock, and the
 * floating Dynamic Island dark-glass capsule centered at the top.
 *
 * @param {any} cr
 * @param {number} width
 * @param {number} height
 * @param {object} [context]
 */
export function drawIslandPreview(cr, width, height, context = {}) {
    if (width <= 0 || height <= 0)
        return;

    const isActive = context?.extension?.status?.isActive ?? true;
    const theme = context?.theme ?? null;
    const palette = getPreviewPalette(theme);

    cr.save();
    drawDesktopBackdrop(cr, width, height, {showTopBar: false, showDock: true, theme});

    // Miniature floating background and foreground windows
    const winAreaTop = Math.max(36, height * 0.24);
    const winAreaBottom = height - Math.max(32, height * 0.18);
    const winAreaH = Math.max(30, winAreaBottom - winAreaTop);

    drawMiniWindow(
        cr,
        width * 0.11,
        winAreaTop + winAreaH * 0.08,
        width * 0.44,
        winAreaH * 0.78,
        {focused: false, radius: 9, theme}
    );

    drawMiniWindow(
        cr,
        width * 0.36,
        winAreaTop,
        width * 0.52,
        winAreaH * 0.88,
        {focused: true, radius: 10, theme}
    );

    // Floating Dynamic Island capsule centered at the top
    const pillH = Math.max(18, Math.min(26, height * 0.115));
    const pillW = Math.min(width * 0.48, Math.max(122, pillH * 6.2));
    const pillX = (width - pillW) / 2;
    const pillY = Math.max(8, height * 0.048);

    // Theme-adapted capsule surface & crisp hairline border (no blue halo)
    roundedRectPath(cr, pillX, pillY, pillW, pillH, pillH / 2);
    setTokenColor(cr, palette.overlaySurface, palette.overlaySurfaceAlpha);
    cr.fillPreserve();
    setTokenColor(
        cr,
        palette.overlayBorder,
        isActive ? palette.overlayBorderAlpha : (palette.highContrast ? 0.60 : 0.12)
    );
    cr.setLineWidth(palette.overlayBorderWidth);
    cr.stroke();

    const centerY = pillY + pillH / 2;

    // Left: numbered active workspace pill ("1")
    const wsPillH = Math.max(11, pillH * 0.62);
    const wsPillW = Math.max(14, wsPillH * 1.18);
    const wsPillX = pillX + pillH * 0.28;
    const wsPillY = centerY - wsPillH / 2;

    roundedRectPath(cr, wsPillX, wsPillY, wsPillW, wsPillH, wsPillH / 2);
    setTokenColor(cr, palette.activeBg, isActive ? 0.96 : palette.inactiveAlpha);
    cr.fill();

    cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
    cr.setFontSize(Math.max(7.5, wsPillH * 0.66));
    const wsExt = cr.textExtents('1');
    setTokenColor(cr, palette.inkOnActive, isActive ? 0.96 : 0.72);
    cr.moveTo(
        wsPillX + wsPillW / 2 - (wsExt.width / 2 + wsExt.xBearing),
        centerY - (wsExt.height / 2 + wsExt.yBearing)
    );
    cr.showText('1');

    // Center: bold monochrome clock readout
    cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
    cr.setFontSize(Math.max(8.5, pillH * 0.46));
    const clockText = '12:30';
    const clockExt = cr.textExtents(clockText);
    setTokenColor(cr, palette.inkHighlight, isActive ? 0.96 : (palette.highContrast ? 0.70 : 0.52));
    cr.moveTo(
        pillX + pillW / 2 - (clockExt.width / 2 + clockExt.xBearing),
        centerY - (clockExt.height / 2 + clockExt.yBearing)
    );
    cr.showText(clockText);

    // Right: crisp notification bell icon + subtle monochrome indicator dot
    const rightAnchor = pillX + pillW - pillH * 0.38;
    const dotR = Math.max(1.8, pillH * 0.085);
    const dotCx = rightAnchor - dotR;
    cr.newPath();
    cr.arc(dotCx, centerY, dotR, 0, Math.PI * 2);
    setTokenColor(cr, palette.inkHighlight, isActive ? 0.85 : (palette.highContrast ? 0.60 : 0.35));
    cr.fill();

    // Miniature notification bell silhouette to the left of the indicator dot
    const bellScale = Math.max(7.5, pillH * 0.42);
    const bellCx = dotCx - dotR - Math.max(6.5, bellScale * 0.82);
    const bellTop = centerY - bellScale * 0.44;
    const bellRimY = centerY + bellScale * 0.24;
    const bellHalfW = bellScale * 0.42;

    cr.newPath();
    cr.arc(bellCx, bellTop + bellScale * 0.26, bellScale * 0.26, Math.PI, 0);
    cr.lineTo(bellCx + bellScale * 0.28, bellRimY - bellScale * 0.10);
    cr.lineTo(bellCx + bellHalfW, bellRimY);
    cr.lineTo(bellCx - bellHalfW, bellRimY);
    cr.lineTo(bellCx - bellScale * 0.28, bellRimY - bellScale * 0.10);
    cr.closePath();
    setTokenColor(cr, palette.inkPrimary, isActive ? 0.88 : (palette.highContrast ? 0.62 : 0.40));
    cr.fill();

    // Bell clapper dot beneath rim
    cr.newPath();
    cr.arc(bellCx, bellRimY + bellScale * 0.15, Math.max(1.0, bellScale * 0.11), 0, Math.PI * 2);
    setTokenColor(cr, palette.inkPrimary, isActive ? 0.88 : (palette.highContrast ? 0.62 : 0.40));
    cr.fill();

    cr.restore();
}

/**
 * Renders the mini GNOME desktop preview for Nomon Inset (inset@nomon.local):
 * uniform outer and inner inset margins, gap-aware BSP tiling cards, subtle
 * top clearance for Nomon Island, and a crisp active tile highlight.
 *
 * @param {any} cr
 * @param {number} width
 * @param {number} height
 * @param {object} [context]
 */
export function drawInsetPreview(cr, width, height, context = {}) {
    if (width <= 0 || height <= 0)
        return;

    const isActive = context?.extension?.status?.isActive ?? true;
    const theme = context?.theme ?? null;
    const palette = getPreviewPalette(theme);

    cr.save();
    drawDesktopBackdrop(cr, width, height, {showTopBar: false, showDock: true, theme});

    // Subtle miniature Island capsule at top to illustrate top clearance
    const capH = Math.max(10, Math.min(14, height * 0.065));
    const capW = Math.min(width * 0.28, 86);
    const capX = (width - capW) / 2;
    const capY = Math.max(6, height * 0.032);
    roundedRectPath(cr, capX, capY, capW, capH, capH / 2);
    setTokenColor(cr, palette.overlaySurface, palette.highContrast ? 1.0 : 0.92);
    cr.fillPreserve();
    setTokenColor(cr, palette.borderExpanded, palette.highContrast ? 0.90 : (palette.dark ? 0.18 : 0.28));
    cr.setLineWidth(palette.highContrast ? 1.5 : 0.9);
    cr.stroke();

    // Uniform outer & inner inset layout metrics
    const outerX = Math.max(12, Math.round(width * 0.055));
    const topClearance = capY + capH + Math.max(8, Math.round(height * 0.045));
    const dockClearance = Math.max(30, Math.round(height * 0.17));
    const innerGap = Math.max(7, Math.round(Math.min(width, height) * 0.036));

    const availW = Math.max(40, width - outerX * 2);
    const availH = Math.max(36, height - topClearance - dockClearance);

    const leftW = Math.round((availW - innerGap) * 0.54);
    const rightW = availW - innerGap - leftW;
    const rightX = outerX + leftW + innerGap;
    const topRightH = Math.round((availH - innerGap) * 0.52);
    const bottomRightH = availH - innerGap - topRightH;
    const bottomRightY = topClearance + topRightH + innerGap;

    // Subtle dashed outer inset boundary guide
    cr.save();
    roundedRectPath(cr, outerX - 3, topClearance - 3, availW + 6, availH + 6, 12);
    setTokenColor(
        cr,
        palette.focusAccent,
        isActive ? (palette.highContrast ? 0.72 : (palette.dark ? 0.22 : 0.34)) : 0.12
    );
    cr.setLineWidth(palette.highContrast ? 1.4 : 0.9);
    cr.setDash([3, 3], 0);
    cr.stroke();
    cr.restore();

    // Primary focused left tile (with crisp focus accent ring)
    drawMiniWindow(cr, outerX, topClearance, leftW, availH, {
        focused: true,
        accentOutline: isActive,
        radius: 10,
        theme,
    });

    // Top-right secondary tile
    drawMiniWindow(cr, rightX, topClearance, rightW, topRightH, {
        focused: false,
        radius: 9,
        theme,
    });

    // Bottom-right secondary tile
    drawMiniWindow(cr, rightX, bottomRightY, rightW, bottomRightH, {
        focused: false,
        radius: 9,
        theme,
    });

    cr.restore();
}

/**
 * Generic fallback mini GNOME desktop preview for any future or unknown
 * @nomon.local extension.
 *
 * @param {any} cr
 * @param {number} width
 * @param {number} height
 * @param {object} [context]
 */
export function drawGenericNomonPreview(cr, width, height, context = {}) {
    if (width <= 0 || height <= 0)
        return;

    const isActive = context?.extension?.status?.isActive ?? false;
    const theme = context?.theme ?? null;
    const palette = getPreviewPalette(theme);

    cr.save();
    drawDesktopBackdrop(cr, width, height, {showTopBar: true, showDock: true, theme});

    // Centered single floating desktop window
    const winW = width * 0.62;
    const winH = height * 0.52;
    const winX = (width - winW) / 2;
    const winY = (height - winH) / 2 - height * 0.02;

    drawMiniWindow(cr, winX, winY, winW, winH, {
        focused: true,
        accentOutline: isActive,
        radius: 10,
        theme,
    });

    // Subtle Nomon accent badge pill centered on the window
    const badgeW = Math.min(76, winW * 0.42);
    const badgeH = Math.max(16, Math.min(22, height * 0.095));
    const badgeX = (width - badgeW) / 2;
    const badgeY = winY + winH * 0.56;

    roundedRectPath(cr, badgeX, badgeY, badgeW, badgeH, badgeH / 2);
    setTokenColor(
        cr,
        isActive ? palette.activeBg : palette.controlSurface,
        isActive ? 0.94 : (palette.highContrast ? 0.92 : (palette.dark ? 0.22 : 0.14))
    );
    cr.fillPreserve();
    setTokenColor(cr, palette.borderExpanded, palette.highContrast ? 0.92 : (palette.dark ? 0.20 : 0.28));
    cr.setLineWidth(palette.strokeWidth);
    cr.stroke();

    // Inner dot + bar motif inside badge
    const dotR = Math.max(2.2, badgeH * 0.14);
    const cy = badgeY + badgeH / 2;
    cr.arc(badgeX + badgeH * 0.45, cy, dotR, 0, Math.PI * 2);
    setTokenColor(cr, isActive ? palette.inkOnActive : palette.focusAccent, 0.92);
    cr.fill();

    const barX = badgeX + badgeH * 0.45 + dotR + 6;
    const barW = Math.max(12, badgeW - (barX - badgeX) - badgeH * 0.40);
    const barH = Math.max(3, badgeH * 0.20);
    roundedRectPath(cr, barX, cy - barH / 2, barW, barH, barH / 2);
    setTokenColor(cr, isActive ? palette.inkOnActive : palette.inkPrimary, palette.highContrast ? 0.94 : 0.78);
    cr.fill();

    cr.restore();
}

/**
 * Renders the mini GNOME desktop preview for Nomon File (file@nomon.local):
 * obsidian desktop window with a cursor-centered radial file action wheel,
 * pure white active slice, outer format sub-arc, and focus accent highlight.
 *
 * @param {any} cr
 * @param {number} width
 * @param {number} height
 * @param {object} [context]
 */
export function drawFilePreview(cr, width, height, context = {}) {
    if (width <= 0 || height <= 0)
        return;

    const isActive = context?.extension?.status?.isActive ?? true;
    const theme = context?.theme ?? null;
    const palette = getPreviewPalette(theme);

    cr.save();
    drawDesktopBackdrop(cr, width, height, {showTopBar: true, showDock: true, theme});

    const topBarH = Math.max(12, Math.round(height * 0.075));
    const dockClearance = Math.max(28, Math.round(height * 0.165));
    const winW = width * 0.68;
    const winX = (width - winW) / 2;
    const winY = topBarH + Math.max(6, Math.round(height * 0.032));
    const winH = Math.max(60, height - winY - dockClearance - Math.max(4, Math.round(height * 0.02)));

    drawMiniWindow(cr, winX, winY, winW, winH, {
        focused: true,
        accentOutline: false,
        radius: 10,
        showContentLines: false,
        theme,
    });

    const headerH = Math.min(16, Math.max(10, winH * 0.18));
    const bodyTop = winY + headerH;
    const bodyH = Math.max(36, winY + winH - bodyTop);
    const margin = Math.max(6, bodyH * 0.075);
    const maxSubOuterR = Math.max(20, (bodyH - margin * 2) / 2);

    const cx = width * 0.50;
    const cy = bodyTop + bodyH * 0.52;
    const outerR = Math.min(Math.max(20, Math.min(width, height) * 0.165), maxSubOuterR * 0.72);
    const innerR = outerR * 0.36;
    const subInnerR = outerR + 3.0;
    const subOuterR = Math.min(maxSubOuterR, outerR + Math.max(8, outerR * 0.32));

    // Subtle radial backdrop ring
    cr.newPath();
    cr.arc(cx, cy, outerR, 0, Math.PI * 2);
    cr.arcNegative(cx, cy, innerR, Math.PI * 2, 0);
    cr.closePath();
    setTokenColor(cr, palette.overlaySurface, palette.highContrast ? 1.0 : 0.94);
    cr.fillPreserve();
    setTokenColor(cr, palette.borderExpanded, palette.highContrast ? 0.92 : (palette.dark ? 0.18 : 0.28));
    cr.setLineWidth(palette.highContrast ? 1.5 : 0.9);
    cr.stroke();

    // Five slices, top-right slice active in high-contrast accent surface
    const sliceCount = 5;
    const step = (Math.PI * 2) / sliceCount;
    const gap = 0.05;
    const startBase = -Math.PI / 2;

    for (let i = 0; i < sliceCount; i++) {
        const s = startBase + i * step + gap;
        const e = startBase + (i + 1) * step - gap;
        const highlighted = i === 0 && isActive;

        cr.newPath();
        cr.arc(cx, cy, outerR - 1.5, s, e);
        cr.arcNegative(cx, cy, innerR + 1.5, e, s);
        cr.closePath();

        if (highlighted) {
            setTokenColor(cr, palette.activeBg, 0.98);
            cr.fillPreserve();
            setTokenColor(cr, palette.focusAccent, palette.highContrast ? 1.0 : 0.90);
            cr.setLineWidth(palette.highContrast ? 1.6 : 1.1);
            cr.stroke();
        } else {
            setTokenColor(
                cr,
                palette.dark ? palette.cardSurface : palette.controlSurface,
                palette.highContrast ? 0.85 : (palette.dark ? 0.12 : 0.14)
            );
            cr.fillPreserve();
            setTokenColor(cr, palette.cardBorder, palette.highContrast ? 0.82 : (palette.dark ? 0.16 : 0.24));
            cr.setLineWidth(palette.thinStrokeWidth);
            cr.stroke();
        }
    }

    // Outer format sub-arc for active category slice
    if (isActive) {
        const parentMid = startBase + step / 2;
        const subCount = 3;
        const subSpan = 0.34;
        const subGap = 0.06;
        const total = subCount * subSpan + (subCount - 1) * subGap;
        const firstStart = parentMid - total / 2;

        for (let j = 0; j < subCount; j++) {
            const s = firstStart + j * (subSpan + subGap);
            const e = s + subSpan;
            cr.newPath();
            cr.arc(cx, cy, subOuterR, s, e);
            cr.arcNegative(cx, cy, subInnerR, e, s);
            cr.closePath();
            if (j === 1) {
                setTokenColor(cr, palette.activeBg, 0.96);
                cr.fillPreserve();
                setTokenColor(cr, palette.focusAccent, palette.highContrast ? 1.0 : 0.95);
                cr.setLineWidth(palette.strokeWidth);
                cr.stroke();
            } else {
                setTokenColor(cr, palette.overlaySurface, palette.highContrast ? 1.0 : 0.92);
                cr.fillPreserve();
                setTokenColor(cr, palette.borderExpanded, palette.highContrast ? 0.88 : (palette.dark ? 0.22 : 0.30));
                cr.setLineWidth(palette.thinStrokeWidth);
                cr.stroke();
            }
        }
    }

    // Center hub pill dot
    cr.newPath();
    cr.arc(cx, cy, Math.max(4, innerR - 2), 0, Math.PI * 2);
    setTokenColor(cr, palette.overlaySurface, palette.highContrast ? 1.0 : 0.96);
    cr.fillPreserve();
    setTokenColor(
        cr,
        isActive ? palette.focusAccent : palette.borderExpanded,
        isActive ? (palette.highContrast ? 1.0 : 0.72) : (palette.highContrast ? 0.80 : 0.22)
    );
    cr.setLineWidth(palette.strokeWidth);
    cr.stroke();

    // Miniature cursor triangle at the wheel center
    cr.newPath();
    cr.moveTo(cx, cy);
    cr.lineTo(cx, cy + 8.5);
    cr.lineTo(cx + 2.6, cy + 6.4);
    cr.lineTo(cx + 6.2, cy + 6.2);
    cr.closePath();
    setTokenColor(cr, palette.inkHighlight, 0.96);
    cr.fillPreserve();
    setTokenColor(cr, palette.overlaySurface, 0.94);
    cr.setLineWidth(palette.highContrast ? 1.0 : 0.7);
    cr.stroke();

    cr.restore();
}

/**
 * Renders the mini GNOME desktop preview for Nomon Clip (clip@nomon.local):
 * obsidian desktop with a centered dark-glass clipboard palette card,
 * search bar, filter chips, highlighted pure-white selected row, color
 * swatch preview, and focus accent ring.
 *
 * @param {any} cr
 * @param {number} width
 * @param {number} height
 * @param {object} [context]
 */
export function drawClipPreview(cr, width, height, context = {}) {
    if (width <= 0 || height <= 0)
        return;

    const isActive = context?.extension?.status?.isActive ?? true;
    const theme = context?.theme ?? null;
    const palette = getPreviewPalette(theme);

    cr.save();
    drawDesktopBackdrop(cr, width, height, {showTopBar: true, showDock: true, theme});

    const cardW = Math.min(width * 0.48, 176);
    const cardH = Math.min(height * 0.66, 148);
    const cardX = (width - cardW) / 2;
    const cardY = (height - cardH) / 2 - height * 0.02;

    // Outer clipboard palette container
    roundedRectPath(cr, cardX, cardY, cardW, cardH, 13);
    setTokenColor(cr, palette.overlaySurface, palette.highContrast ? 1.0 : 0.96);
    cr.fillPreserve();
    setTokenColor(
        cr,
        isActive ? palette.borderExpanded : palette.borderSubtle,
        palette.highContrast ? 0.94 : (palette.dark ? 0.20 : 0.28)
    );
    cr.setLineWidth(palette.strokeWidth);
    cr.stroke();

    const pad = Math.max(8, cardW * 0.06);
    const innerW = cardW - pad * 2;
    let curY = cardY + pad;

    // Search input pill with focus accent border
    const searchH = Math.max(12, cardH * 0.13);
    roundedRectPath(cr, cardX + pad, curY, innerW - 18, searchH, 6);
    setTokenColor(
        cr,
        palette.dark ? palette.cardSurface : palette.controlSurface,
        palette.highContrast ? 0.90 : (palette.dark ? 0.14 : 0.10)
    );
    cr.fillPreserve();
    setTokenColor(cr, palette.focusAccent, isActive ? (palette.highContrast ? 1.0 : 0.85) : 0.25);
    cr.setLineWidth(palette.highContrast ? 1.5 : 0.9);
    cr.stroke();

    // Mini incognito icon circle
    const iconR = searchH * 0.44;
    cr.newPath();
    cr.arc(cardX + cardW - pad - iconR, curY + searchH / 2, iconR, 0, Math.PI * 2);
    setTokenColor(cr, palette.controlSurface, palette.highContrast ? 0.92 : (palette.dark ? 0.28 : 0.16));
    cr.fill();
    curY += searchH + 6;

    // Filter chips row
    const chipH = Math.max(7, cardH * 0.075);
    let chipX = cardX + pad;
    const chipWidths = [24, 30, 28];
    for (let i = 0; i < chipWidths.length; i++) {
        const cw = Math.min(chipWidths[i], innerW * 0.30);
        roundedRectPath(cr, chipX, curY, cw, chipH, chipH / 2);
        setTokenColor(
            cr,
            i === 0 && isActive
                ? palette.activeBg
                : (palette.dark ? palette.cardSurface : palette.controlSurface),
            i === 0 && isActive ? 0.96 : (palette.highContrast ? 0.85 : (palette.dark ? 0.16 : 0.14))
        );
        cr.fill();
        chipX += cw + 4;
    }
    curY += chipH + 7;

    // History item rows (row 0 selected, row 1 has color swatch)
    const rowH = Math.max(14, (cardY + cardH - pad - curY - 12) / 3);
    for (let r = 0; r < 3; r++) {
        const ry = curY + r * (rowH + 5);
        const selected = r === 0 && isActive;

        roundedRectPath(cr, cardX + pad, ry, innerW, rowH, 6);
        setTokenColor(
            cr,
            selected
                ? palette.activeBg
                : (palette.dark ? palette.cardSurface : palette.controlSurface),
            selected ? 0.98 : (palette.highContrast ? 0.88 : (palette.dark ? 0.11 : 0.09))
        );
        cr.fillPreserve();
        setTokenColor(
            cr,
            selected ? palette.focusAccent : palette.cardBorder,
            selected ? (palette.highContrast ? 1.0 : 0.85) : (palette.highContrast ? 0.78 : (palette.dark ? 0.14 : 0.20))
        );
        cr.setLineWidth(selected ? (palette.highContrast ? 1.5 : 0.9) : palette.thinStrokeWidth);
        cr.stroke();

        // Swatch/icon square
        const sw = Math.max(6, rowH * 0.50);
        roundedRectPath(cr, cardX + pad + 5, ry + (rowH - sw) / 2, sw, sw, 2.2);
        if (r === 1)
            setTokenColor(cr, palette.focusAccent, 0.95);
        else if (selected)
            setTokenColor(cr, palette.inkOnActive, 0.84);
        else
            setTokenColor(cr, palette.inkMuted, palette.highContrast ? 0.85 : 0.50);
        cr.fill();

        // Text line bars
        const tx = cardX + pad + 5 + sw + 6;
        const barW = Math.max(14, (innerW - (tx - (cardX + pad)) - 8) * (r === 2 ? 0.62 : 0.86));
        roundedRectPath(cr, tx, ry + rowH * 0.34, barW, Math.max(2.6, rowH * 0.18), 1.5);
        setTokenColor(
            cr,
            selected ? palette.inkOnActive : palette.inkPrimary,
            selected ? 0.92 : (palette.highContrast ? 0.92 : 0.72)
        );
        cr.fill();
    }

    cr.restore();
}

/**
 * Renders the mini GNOME desktop preview for Nomon Focus (focus@nomon.local):
 * obsidian desktop with Nomon Island and the companion Focus capsule beside it
 * displaying a live progress ring dot, countdown pill, and subtle control dots.
 *
 * @param {any} cr
 * @param {number} width
 * @param {number} height
 * @param {object} [context]
 */
export function drawFocusPreview(cr, width, height, context = {}) {
    if (width <= 0 || height <= 0)
        return;

    const isActive = context?.extension?.status?.isActive ?? true;
    const theme = context?.theme ?? null;
    const palette = getPreviewPalette(theme);

    cr.save();
    drawDesktopBackdrop(cr, width, height, {showTopBar: false, showDock: true, theme});

    // Calm central workspace window motif
    const winTop = Math.max(38, height * 0.23);
    const winH = Math.max(36, height - winTop - Math.max(30, height * 0.17));
    const actualWinH = winH * 0.94;
    drawMiniWindow(
        cr,
        width * 0.18,
        winTop,
        width * 0.64,
        actualWinH,
        {focused: true, radius: 10, showContentLines: false, theme}
    );

    const headerH = Math.min(16, Math.max(10, actualWinH * 0.18));
    const bodyTop = winTop + headerH;
    const bodyBottom = winTop + actualWinH;
    const bodyH = Math.max(30, bodyBottom - bodyTop);

    // Mini focus progress ring inside the window body with clean clearance
    const ringCx = width * 0.50;
    const ringR = Math.max(13, Math.min(width * 0.11, bodyH * 0.27));
    const ringCy = bodyTop + bodyH * 0.39;
    cr.setLineWidth(palette.highContrast ? 3.8 : 3.2);
    setTokenColor(
        cr,
        palette.inkHighlight,
        palette.highContrast ? 0.32 : (palette.dark ? 0.10 : 0.14)
    );
    cr.arc(ringCx, ringCy, ringR, 0, Math.PI * 2);
    cr.stroke();
    setTokenColor(
        cr,
        isActive ? palette.focusAccent : palette.inkMuted,
        isActive ? (palette.highContrast ? 1.0 : 0.95) : (palette.highContrast ? 0.65 : 0.45)
    );
    cr.arc(ringCx, ringCy, ringR, -Math.PI / 2, Math.PI * 0.85);
    cr.stroke();

    // Inner timer readout bars inside the progress ring
    const timerW = Math.max(18, ringR * 1.15);
    const timerH = Math.max(3.6, ringR * 0.22);
    roundedRectPath(cr, ringCx - timerW / 2, ringCy - timerH * 0.95, timerW, timerH, timerH / 2);
    setTokenColor(cr, palette.inkHighlight, isActive ? 0.94 : (palette.highContrast ? 0.68 : 0.45));
    cr.fill();
    const phaseW = timerW * 0.56;
    const phaseH = Math.max(2.2, timerH * 0.55);
    roundedRectPath(cr, ringCx - phaseW / 2, ringCy + timerH * 0.45, phaseW, phaseH, phaseH / 2);
    setTokenColor(cr, palette.inkMuted, isActive ? (palette.highContrast ? 0.86 : 0.65) : 0.32);
    cr.fill();

    // Subtle Start/Pause pill button bar below the ring
    const ctaW = Math.max(38, ringR * 2.15);
    const ctaH = Math.max(9, Math.min(13, bodyH * 0.14));
    const ctaY = Math.min(bodyBottom - ctaH - 7, ringCy + ringR + Math.max(7, bodyH * 0.08));
    roundedRectPath(cr, ringCx - ctaW / 2, ctaY, ctaW, ctaH, ctaH / 2);
    setTokenColor(cr, isActive ? palette.activeBg : palette.controlSurface, isActive ? 0.94 : 0.55);
    cr.fill();
    const ctaInnerW = ctaW * 0.46;
    const ctaInnerH = Math.max(2.4, ctaH * 0.28);
    roundedRectPath(
        cr,
        ringCx - ctaInnerW / 2,
        ctaY + (ctaH - ctaInnerH) / 2,
        ctaInnerW,
        ctaInnerH,
        ctaInnerH / 2
    );
    setTokenColor(cr, isActive ? palette.inkOnActive : palette.inkMuted, 0.90);
    cr.fill();

    // Top row: Nomon Island pill + Companion Focus capsule side by side
    const pillH = Math.max(18, Math.min(25, height * 0.11));
    const pillY = Math.max(8, height * 0.048);
    const islandW = Math.min(width * 0.36, Math.max(92, pillH * 4.8));
    const focusW = Math.min(width * 0.25, Math.max(66, pillH * 3.3));
    const gap = 8;
    const totalW = islandW + gap + focusW;
    const islandX = (width - totalW) / 2;
    const focusX = islandX + islandW + gap;
    const centerY = pillY + pillH / 2;

    // Island capsule
    roundedRectPath(cr, islandX, pillY, islandW, pillH, pillH / 2);
    setTokenColor(cr, palette.overlaySurface, palette.overlaySurfaceAlpha);
    cr.fillPreserve();
    setTokenColor(
        cr,
        palette.overlayBorder,
        isActive ? (palette.highContrast ? 0.94 : (palette.dark ? 0.20 : 0.30)) : 0.14
    );
    cr.setLineWidth(palette.strokeWidth);
    cr.stroke();

    const clockW = Math.max(22, islandW * 0.28);
    const clockH = Math.max(3.8, pillH * 0.22);
    roundedRectPath(cr, islandX + (islandW - clockW) / 2, centerY - clockH / 2, clockW, clockH, clockH / 2);
    setTokenColor(cr, palette.inkHighlight, palette.highContrast ? 0.96 : 0.82);
    cr.fill();

    // Companion Focus capsule halo
    roundedRectPath(cr, focusX - 2, pillY - 2, focusW + 4, pillH + 4, (pillH + 4) / 2);
    setTokenColor(cr, palette.focusAccent, isActive ? (palette.highContrast ? 0.32 : 0.18) : 0.05);
    cr.fill();

    // Companion Focus capsule body
    roundedRectPath(cr, focusX, pillY, focusW, pillH, pillH / 2);
    setTokenColor(cr, palette.overlaySurface, palette.overlaySurfaceAlpha);
    cr.fillPreserve();
    setTokenColor(
        cr,
        palette.overlayBorder,
        isActive ? (palette.highContrast ? 0.96 : (palette.dark ? 0.28 : 0.36)) : 0.14
    );
    cr.setLineWidth(palette.overlayBorderWidth);
    cr.stroke();

    // Active dot + countdown motif + mini pause/skip pills
    const dotR = Math.max(2.4, pillH * 0.14);
    const dotX = focusX + pillH * 0.42;
    cr.arc(dotX, centerY, dotR, 0, Math.PI * 2);
    setTokenColor(cr, isActive ? palette.inkHighlight : palette.inkMuted, 0.95);
    cr.fill();

    const timeW = Math.max(18, focusW * 0.34);
    roundedRectPath(cr, dotX + dotR + 5, centerY - clockH / 2, timeW, clockH, clockH / 2);
    setTokenColor(cr, palette.inkHighlight, isActive ? 0.92 : (palette.highContrast ? 0.65 : 0.45));
    cr.fill();

    const btnR = Math.max(2.6, pillH * 0.16);
    cr.arc(focusX + focusW - pillH * 0.40, centerY, btnR, 0, Math.PI * 2);
    setTokenColor(cr, palette.inkPrimary, isActive ? (palette.highContrast ? 0.60 : 0.32) : 0.16);
    cr.fill();

    cr.restore();
}

/**
 * Renders the mini GNOME desktop preview for Nomon Salah (salah@nomon.local):
 * obsidian desktop with an expanded Nomon Island card containing today's
 * Gregorian/Hijri date header and the fixed 5-column prayer times row.
 *
 * @param {any} cr
 * @param {number} width
 * @param {number} height
 * @param {object} [context]
 */
export function drawSalahPreview(cr, width, height, context = {}) {
    if (width <= 0 || height <= 0)
        return;

    const isActive = context?.extension?.status?.isActive ?? true;
    const theme = context?.theme ?? null;
    const palette = getPreviewPalette(theme);

    cr.save();
    drawDesktopBackdrop(cr, width, height, {showTopBar: false, showDock: true, theme});

    // Subtle background window motif beneath the expanded Island
    const bgWinTop = Math.max(60, height * 0.42);
    const bgWinH = Math.max(32, height - bgWinTop - Math.max(32, height * 0.18));
    drawMiniWindow(
        cr,
        width * 0.14,
        bgWinTop,
        width * 0.72,
        bgWinH,
        {focused: false, radius: 10, theme}
    );

    // Expanded Nomon Island container centered near the top
    const islW = Math.min(width * 0.78, Math.max(176, width - 36));
    const islH = Math.min(height * 0.62, Math.max(92, height * 0.56));
    const islX = (width - islW) / 2;
    const islY = Math.max(10, height * 0.055);
    const islR = Math.min(16, islH * 0.18);

    // Subtle halo around active expanded Island
    roundedRectPath(cr, islX - 2, islY - 2, islW + 4, islH + 4, islR + 2);
    setTokenColor(cr, palette.inkHighlight, isActive ? (palette.dark ? 0.07 : 0.06) : 0.02);
    cr.fill();

    // Expanded Island body
    roundedRectPath(cr, islX, islY, islW, islH, islR);
    setTokenColor(cr, palette.overlaySurface, palette.overlaySurfaceAlpha);
    cr.fillPreserve();
    setTokenColor(
        cr,
        palette.borderExpanded,
        isActive ? (palette.highContrast ? 0.94 : (palette.dark ? 0.22 : 0.28)) : 0.12
    );
    cr.setLineWidth(palette.strokeWidth);
    cr.stroke();

    // Compact Island header row (clock bar + tiny circular action dots)
    const padX = Math.max(10, islW * 0.042);
    const headerY = islY + Math.max(9, islH * 0.11);
    const hdrBarH = Math.max(4, islH * 0.045);
    const hdrBarW = Math.max(32, islW * 0.22);
    roundedRectPath(cr, islX + padX, headerY, hdrBarW, hdrBarH, hdrBarH / 2);
    setTokenColor(cr, palette.inkHighlight, isActive ? 0.85 : (palette.highContrast ? 0.62 : 0.42));
    cr.fill();

    const dotR = Math.max(3.0, islH * 0.038);
    const dotCy = headerY + hdrBarH / 2;
    for (let i = 0; i < 3; i++) {
        const cx = islX + islW - padX - dotR - i * (dotR * 2 + 4);
        cr.arc(cx, dotCy, dotR, 0, Math.PI * 2);
        setTokenColor(
            cr,
            palette.controlSurface,
            isActive ? (palette.highContrast ? 0.90 : (palette.dark ? 0.16 : 0.14)) : 0.08
        );
        cr.fill();
    }

    // Fixed Prayer & Hijri card inside the expanded Island
    const cardX = islX + padX;
    const cardY = headerY + hdrBarH + Math.max(8, islH * 0.09);
    const cardW = islW - padX * 2;
    const cardH = Math.max(48, islH - (cardY - islY) - Math.max(10, islH * 0.10));
    const cardR = Math.min(10, cardH * 0.20);

    roundedRectPath(cr, cardX, cardY, cardW, cardH, cardR);
    setTokenColor(
        cr,
        palette.dark ? palette.cardSurface : palette.controlSurface,
        isActive ? (palette.highContrast ? 0.90 : (palette.dark ? 0.08 : 0.08)) : 0.04
    );
    cr.fillPreserve();
    setTokenColor(
        cr,
        palette.cardBorder,
        isActive ? (palette.highContrast ? 0.86 : (palette.dark ? 0.14 : 0.22)) : 0.07
    );
    cr.setLineWidth(palette.strokeWidth);
    cr.stroke();

    // Date row inside Prayer card: Gregorian + Hijri bars (left) & countdown pill (right)
    const innerPad = Math.max(7, cardW * 0.032);
    const gregW = Math.max(38, cardW * 0.34);
    const gregH = Math.max(3.4, cardH * 0.068);
    const gregY = cardY + innerPad;
    roundedRectPath(cr, cardX + innerPad, gregY, gregW, gregH, gregH / 2);
    setTokenColor(cr, palette.inkPrimary, isActive ? 0.88 : (palette.highContrast ? 0.65 : 0.45));
    cr.fill();

    const hijriW = gregW * 0.78;
    const hijriH = Math.max(2.6, gregH * 0.76);
    const hijriY = gregY + gregH + Math.max(3, cardH * 0.045);
    roundedRectPath(cr, cardX + innerPad, hijriY, hijriW, hijriH, hijriH / 2);
    setTokenColor(cr, palette.inkMuted, isActive ? (palette.highContrast ? 0.85 : 0.72) : 0.36);
    cr.fill();

    // Subtle countdown pill on right
    const badgeW = Math.max(32, cardW * 0.22);
    const badgeH = Math.max(10, gregH * 2.8);
    const badgeX = cardX + cardW - innerPad - badgeW;
    const badgeY = gregY;
    roundedRectPath(cr, badgeX, badgeY, badgeW, badgeH, badgeH / 2);
    setTokenColor(
        cr,
        palette.controlSurface,
        isActive ? (palette.highContrast ? 0.92 : (palette.dark ? 0.14 : 0.12)) : 0.07
    );
    cr.fill();
    const badgeBarW = badgeW * 0.62;
    const badgeBarH = Math.max(2.4, badgeH * 0.26);
    roundedRectPath(
        cr,
        badgeX + (badgeW - badgeBarW) / 2,
        badgeY + (badgeH - badgeBarH) / 2,
        badgeBarW,
        badgeBarH,
        badgeBarH / 2
    );
    setTokenColor(cr, palette.inkSecondary, isActive ? (palette.highContrast ? 0.94 : 0.85) : 0.40);
    cr.fill();

    // 5-column homogeneous prayer time tiles (Fajr, Dhuhr, Asr [active], Maghrib, Isha)
    const gridGap = Math.max(4, cardW * 0.018);
    const gridTop = hijriY + hijriH + Math.max(6, cardH * 0.11);
    const gridH = Math.max(22, cardY + cardH - gridTop - innerPad);
    const gridW = cardW - innerPad * 2;
    const slotW = (gridW - gridGap * 4) / 5;
    const slotR = Math.min(8, gridH * 0.24);
    const activeSlotIndex = 2; // Asr highlighted

    for (let i = 0; i < 5; i++) {
        const slotX = cardX + innerPad + i * (slotW + gridGap);
        const isCurrent = isActive && i === activeSlotIndex;

        roundedRectPath(cr, slotX, gridTop, slotW, gridH, slotR);
        setTokenColor(
            cr,
            isCurrent ? palette.activeBg : palette.controlSurface,
            isCurrent ? 0.98 : (isActive ? (palette.highContrast ? 0.88 : (palette.dark ? 0.11 : 0.10)) : 0.06)
        );
        cr.fill();

        const nameW = slotW * 0.54;
        const nameH = Math.max(2.2, gridH * 0.12);
        roundedRectPath(
            cr,
            slotX + (slotW - nameW) / 2,
            gridTop + gridH * 0.28 - nameH / 2,
            nameW,
            nameH,
            nameH / 2
        );
        setTokenColor(
            cr,
            isCurrent ? palette.inkOnActive : palette.inkMuted,
            isCurrent ? 0.78 : (isActive ? (palette.highContrast ? 0.84 : 0.65) : 0.35)
        );
        cr.fill();

        const timeW = slotW * 0.68;
        const timeH = Math.max(3.2, gridH * 0.16);
        roundedRectPath(
            cr,
            slotX + (slotW - timeW) / 2,
            gridTop + gridH * 0.66 - timeH / 2,
            timeW,
            timeH,
            timeH / 2
        );
        setTokenColor(
            cr,
            isCurrent ? palette.inkOnActive : palette.inkPrimary,
            isCurrent ? 0.96 : (isActive ? (palette.highContrast ? 0.94 : 0.88) : 0.42)
        );
        cr.fill();
    }

    cr.restore();
}

/**
 * Renders the mini GNOME desktop preview for Nomon Shelf (shelf@nomon.local):
 * floating top Island capsule with an attached 5-slot obsidian drop shelf
 * drawer holding file, link, image, and highlighted active drop slot cards.
 *
 * @param {any} cr
 * @param {number} width
 * @param {number} height
 * @param {object} [context]
 */
export function drawShelfPreview(cr, width, height, context = {}) {
    if (width <= 0 || height <= 0)
        return;

    const isActive = context?.extension?.status?.isActive ?? true;
    const theme = context?.theme ?? null;
    const palette = getPreviewPalette(theme);

    cr.save();
    drawDesktopBackdrop(cr, width, height, {showTopBar: false, showDock: true, theme});

    // Background miniature window
    const winW = width * 0.56;
    const winH = height * 0.44;
    drawMiniWindow(cr, width * 0.08, height * 0.44, winW, winH, {
        focused: false,
        radius: 9,
        theme,
    });

    // Top compact Island capsule
    const capH = Math.max(12, Math.min(18, height * 0.08));
    const capW = Math.min(width * 0.34, 108);
    const capX = (width - capW) / 2;
    const capY = Math.max(8, height * 0.05);

    roundedRectPath(cr, capX, capY, capW, capH, capH / 2);
    setTokenColor(cr, palette.overlaySurface, palette.overlaySurfaceAlpha);
    cr.fillPreserve();
    setTokenColor(
        cr,
        palette.overlayBorder,
        isActive ? palette.overlayBorderAlpha : palette.inactiveAlpha
    );
    cr.setLineWidth(palette.overlayBorderWidth);
    cr.stroke();

    // Subtle Island capsule indicators (workspace pill, clock bar, status dot)
    const capMidY = capY + capH / 2;
    const capWsW = Math.max(8, capW * 0.11);
    const capBarH = Math.max(2.6, capH * 0.24);
    roundedRectPath(cr, capX + 8, capMidY - capBarH / 2, capWsW, capBarH, capBarH / 2);
    setTokenColor(cr, palette.inkPrimary, isActive ? (palette.highContrast ? 0.92 : 0.72) : palette.inactiveAlpha);
    cr.fill();

    const capClockW = Math.max(22, capW * 0.28);
    roundedRectPath(cr, capX + (capW - capClockW) / 2, capMidY - capBarH / 2, capClockW, capBarH, capBarH / 2);
    setTokenColor(cr, palette.inkHighlight, isActive ? (palette.highContrast ? 0.98 : 0.88) : palette.inactiveAlpha);
    cr.fill();

    const capDotR = Math.max(1.8, capH * 0.14);
    cr.arc(capX + capW - 9, capMidY, capDotR, 0, Math.PI * 2);
    setTokenColor(cr, palette.focusAccent, isActive ? (palette.highContrast ? 1.0 : 0.92) : palette.inactiveAlpha);
    cr.fill();

    // Attached 5-slot obsidian drop shelf drawer beneath the capsule
    const drawerW = Math.min(width * 0.78, Math.max(168, width * 0.72));
    const drawerH = Math.max(40, Math.min(58, height * 0.27));
    const drawerX = (width - drawerW) / 2;
    const drawerY = capY + capH + Math.max(4, height * 0.025);
    const drawerR = Math.min(12, drawerH * 0.25);

    roundedRectPath(cr, drawerX, drawerY, drawerW, drawerH, drawerR);
    setTokenColor(cr, palette.overlaySurface, palette.overlaySurfaceAlpha);
    cr.fillPreserve();
    setTokenColor(
        cr,
        palette.overlayBorder,
        isActive ? palette.overlayBorderAlpha : palette.inactiveAlpha
    );
    cr.setLineWidth(palette.overlayBorderWidth);
    cr.stroke();

    // Five horizontal shelf slots inside the drawer (3 populated, 1 hovered target, 1 empty)
    const padX = Math.max(6, drawerW * 0.035);
    const padY = Math.max(6, drawerH * 0.15);
    const gap = Math.max(4, drawerW * 0.022);
    const slotCount = 5;
    const slotW = (drawerW - padX * 2 - gap * (slotCount - 1)) / slotCount;
    const slotH = drawerH - padY * 2;
    const slotR = Math.min(7, slotH * 0.22);

    for (let i = 0; i < slotCount; i++) {
        const sx = drawerX + padX + i * (slotW + gap);
        const sy = drawerY + padY;
        const isFilled = i < 3;
        const isHovered = isActive && i === 3;

        roundedRectPath(cr, sx, sy, slotW, slotH, slotR);
        if (isHovered) {
            const hoverFillAlpha = palette.highContrast
                ? (palette.dark ? 0.26 : 0.20)
                : (palette.dark ? 0.22 : 0.16);
            setTokenColor(cr, palette.focusAccent, hoverFillAlpha);
            cr.fillPreserve();
            setTokenColor(cr, palette.focusAccent, palette.highContrast ? 1.0 : 0.92);
            cr.setLineWidth(palette.strokeWidth);
            cr.stroke();
        } else {
            const fillAlpha = isFilled
                ? (isActive ? palette.controlAlpha : palette.inactiveAlpha * 0.5)
                : (palette.highContrast ? 0.35 : (palette.dark ? 0.05 : 0.04));
            setTokenColor(cr, palette.controlSurface, fillAlpha);
            cr.fillPreserve();
            const borderAlpha = isFilled
                ? (isActive ? palette.cardBorderAlpha : palette.inactiveAlpha * 0.7)
                : (palette.highContrast ? palette.cardBorderAlpha * 0.75 : 0.10);
            setTokenColor(cr, palette.cardBorder, borderAlpha);
            cr.setLineWidth(palette.thinStrokeWidth);
            cr.stroke();
        }

        // Miniature icon glyph + label bar inside each slot
        const iconSize = Math.max(5, Math.min(9, slotH * 0.28));
        const iconX = sx + (slotW - iconSize) / 2;
        const iconY = sy + slotH * 0.24;
        roundedRectPath(cr, iconX, iconY, iconSize, iconSize, 2);
        setTokenColor(
            cr,
            isHovered ? palette.focusAccent : (isFilled ? palette.inkPrimary : palette.inkMuted),
            isActive
                ? (isFilled || isHovered ? (palette.highContrast ? 0.98 : 0.88) : (palette.highContrast ? 0.72 : 0.32))
                : palette.inactiveAlpha
        );
        cr.fill();

        const barW = slotW * (isFilled || isHovered ? 0.64 : 0.42);
        const barH = Math.max(2.2, slotH * 0.10);
        roundedRectPath(cr, sx + (slotW - barW) / 2, sy + slotH * 0.68, barW, barH, barH / 2);
        setTokenColor(
            cr,
            isHovered ? palette.inkPrimary : (isFilled ? palette.inkPrimary : palette.inkMuted),
            isActive
                ? (isFilled || isHovered ? (palette.highContrast ? 0.94 : 0.78) : (palette.highContrast ? 0.68 : 0.28))
                : palette.inactiveAlpha
        );
        cr.fill();
    }

    cr.restore();
}

/**
 * Renders the mini GNOME desktop preview for Nomon Touchpad (touchpad@nomon.local):
 * centered obsidian control deck card with perimeter edge sliders, 2x3 action grid,
 * and an active finger indicator dot.
 *
 * @param {any} cr
 * @param {number} width
 * @param {number} height
 * @param {{isActive?: boolean, themeState?: object}} [context]
 */
export function drawTouchpadPreview(cr, width, height, context = {}) {
    if (width <= 0 || height <= 0)
        return;

    const isActive = context?.extension?.status?.isActive ?? true;
    const theme = context?.theme ?? null;
    const palette = getPreviewPalette(theme);

    cr.save();
    drawDesktopBackdrop(cr, width, height, {showTopBar: true, showDock: true, theme});

    const deckW = width * 0.56;
    const deckH = height * 0.54;
    const deckX = (width - deckW) / 2;
    const deckY = height * 0.28;

    roundedRectPath(cr, deckX, deckY, deckW, deckH, 10);
    setTokenColor(cr, palette.overlaySurface, isActive ? palette.overlaySurfaceAlpha : palette.inactiveAlpha);
    cr.fillPreserve();
    setTokenColor(
        cr,
        palette.overlayBorder,
        isActive ? palette.overlayBorderAlpha : palette.inactiveAlpha
    );
    cr.setLineWidth(palette.overlayBorderWidth);
    cr.stroke();

    // Inner touchpad surface
    const pad = 7;
    const sx = deckX + pad;
    const sy = deckY + pad + 10;
    const sw = deckW - pad * 2;
    const sh = deckH - pad * 2 - 10;

    // Header pill dot + label bar
    roundedRectPath(cr, sx, deckY + 6, sw * 0.38, 5, 2.5);
    setTokenColor(cr, palette.inkHighlight, isActive ? 0.85 : palette.inactiveAlpha);
    cr.fill();
    roundedRectPath(cr, sx + sw - 26, deckY + 5, 26, 7, 3.5);
    setTokenColor(
        cr,
        palette.controlSurface,
        isActive ? palette.controlAlpha : palette.inactiveAlpha * 0.5
    );
    cr.fillPreserve();
    setTokenColor(
        cr,
        palette.cardBorder,
        isActive ? palette.cardBorderAlpha : palette.inactiveAlpha * 0.6
    );
    cr.setLineWidth(palette.thinStrokeWidth);
    cr.stroke();

    // Left & right edge sliders
    const edgeW = sw * 0.14;
    roundedRectPath(cr, sx, sy, edgeW, sh, 4);
    setTokenColor(
        cr,
        palette.dark ? palette.cardSurface : palette.controlSurface,
        isActive ? (palette.dark ? palette.cardSurfaceAlpha : palette.controlAlpha) : palette.inactiveAlpha * 0.5
    );
    cr.fillPreserve();
    setTokenColor(
        cr,
        palette.cardBorder,
        isActive ? palette.cardBorderAlpha : palette.inactiveAlpha * 0.6
    );
    cr.setLineWidth(palette.thinStrokeWidth);
    cr.stroke();

    roundedRectPath(cr, sx + sw - edgeW, sy, edgeW, sh, 4);
    setTokenColor(cr, palette.activeBg, isActive ? 0.94 : palette.inactiveAlpha);
    cr.fill();

    // Center 2x3 action grid
    const gx = sx + edgeW + 4;
    const gy = sy;
    const gw = sw - edgeW * 2 - 8;
    const gh = sh;
    const cols = 3;
    const rows = 2;
    const gap = 3;
    const tw = (gw - gap * (cols - 1)) / cols;
    const th = (gh - gap * (rows - 1)) / rows;
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const tx = gx + c * (tw + gap);
            const ty = gy + r * (th + gap);
            const activeTile = r === 0 && c === 1;
            roundedRectPath(cr, tx, ty, tw, th, 3.5);
            if (activeTile) {
                setTokenColor(cr, palette.activeBg, isActive ? 0.96 : palette.inactiveAlpha);
                cr.fillPreserve();
                setTokenColor(
                    cr,
                    palette.focusAccent,
                    isActive ? (palette.highContrast ? 1.0 : 0.85) : palette.inactiveAlpha
                );
                cr.setLineWidth(palette.thinStrokeWidth);
                cr.stroke();
            } else {
                setTokenColor(
                    cr,
                    palette.controlSurface,
                    isActive ? palette.controlAlpha : palette.inactiveAlpha * 0.5
                );
                cr.fillPreserve();
                setTokenColor(
                    cr,
                    palette.cardBorder,
                    isActive ? palette.cardBorderAlpha : palette.inactiveAlpha * 0.6
                );
                cr.setLineWidth(palette.thinStrokeWidth);
                cr.stroke();
            }
        }
    }

    // Live finger dot on right edge slider
    cr.newPath();
    cr.arc(sx + sw - edgeW / 2, sy + sh * 0.36, 3.5, 0, Math.PI * 2);
    setTokenColor(cr, palette.focusAccent, isActive ? 1.0 : palette.inactiveAlpha);
    cr.fillPreserve();
    setTokenColor(cr, palette.inkOnActive, isActive ? 0.85 : palette.inactiveAlpha);
    cr.setLineWidth(palette.thinStrokeWidth);
    cr.stroke();

    cr.restore();
}

/**
 * Renders the mini GNOME desktop preview for Nomon Command (command@nomon.local):
 * obsidian desktop with a centered keyboard command palette modal, focused
 * search bar, category hint chips, and highlighted action rows.
 *
 * @param {any} cr
 * @param {number} width
 * @param {number} height
 * @param {object} [context]
 */
export function drawCommandPreview(cr, width, height, context = {}) {
    if (width <= 0 || height <= 0)
        return;

    const isActive = context?.extension?.status?.isActive ?? true;
    const theme = context?.theme ?? null;
    const palette = getPreviewPalette(theme);

    cr.save();
    drawDesktopBackdrop(cr, width, height, {showTopBar: true, showDock: true, theme});

    const cardW = Math.min(width * 0.56, 198);
    const cardH = Math.min(height * 0.62, 138);
    const cardX = (width - cardW) / 2;
    const cardY = (height - cardH) / 2 - height * 0.04;

    // Outer command palette container
    roundedRectPath(cr, cardX, cardY, cardW, cardH, 13);
    setTokenColor(cr, palette.overlaySurface, palette.highContrast ? 1.0 : 0.96);
    cr.fillPreserve();
    setTokenColor(
        cr,
        isActive ? palette.borderExpanded : palette.borderSubtle,
        palette.highContrast ? 0.94 : (palette.dark ? 0.22 : 0.30)
    );
    cr.setLineWidth(palette.strokeWidth);
    cr.stroke();

    const pad = Math.max(8, cardW * 0.055);
    const innerW = cardW - pad * 2;
    let curY = cardY + pad;

    // Search input pill with focus accent ring
    const searchH = Math.max(13, cardH * 0.15);
    roundedRectPath(cr, cardX + pad, curY, innerW, searchH, 7);
    setTokenColor(
        cr,
        palette.dark ? palette.cardSurface : palette.controlSurface,
        palette.highContrast ? 0.90 : (palette.dark ? 0.16 : 0.10)
    );
    cr.fillPreserve();
    setTokenColor(cr, palette.focusAccent, isActive ? (palette.highContrast ? 1.0 : 0.90) : 0.25);
    cr.setLineWidth(palette.highContrast ? 1.5 : 1.0);
    cr.stroke();

    // Mini prompt line inside search bar
    roundedRectPath(cr, cardX + pad + 8, curY + searchH * 0.34, innerW * 0.38, Math.max(3, searchH * 0.28), 2);
    setTokenColor(cr, palette.inkPrimary, isActive ? 0.72 : palette.inactiveAlpha);
    cr.fill();

    curY += searchH + 6;

    // Category hint pills
    const chipH = 7;
    const chipWidths = [22, 26, 20, 22];
    let chipX = cardX + pad;
    for (let i = 0; i < chipWidths.length; i++) {
        const cw = chipWidths[i];
        roundedRectPath(cr, chipX, curY, cw, chipH, 3.5);
        setTokenColor(
            cr,
            i === 0 ? palette.focusAccent : palette.controlSurface,
            isActive ? (i === 0 ? 0.40 : 0.22) : palette.inactiveAlpha * 0.5
        );
        cr.fill();
        chipX += cw + 4;
    }

    curY += chipH + 6;

    // Result rows (first row selected)
    const rowH = Math.max(14, (cardY + cardH - pad - curY - 8) / 3);
    for (let r = 0; r < 3; r++) {
        const ry = curY + r * (rowH + 4);
        const selected = r === 0;
        roundedRectPath(cr, cardX + pad, ry, innerW, rowH, 6);
        setTokenColor(
            cr,
            selected ? palette.activeBg : palette.cardSurface,
            isActive ? (selected ? 0.16 : 0.10) : palette.inactiveAlpha * 0.4
        );
        cr.fillPreserve();
        if (selected) {
            setTokenColor(cr, palette.focusAccent, isActive ? 0.75 : 0.25);
            cr.setLineWidth(palette.thinStrokeWidth);
            cr.stroke();
        } else {
            cr.newPath();
        }

        // Row icon circle + title bar + category badge
        const iconR = Math.min(4.5, rowH * 0.28);
        cr.newPath();
        cr.arc(cardX + pad + 8, ry + rowH / 2, iconR, 0, Math.PI * 2);
        setTokenColor(cr, selected ? palette.focusAccent : palette.inkMuted, isActive ? 0.85 : palette.inactiveAlpha);
        cr.fill();

        const titleW = innerW * (selected ? 0.46 : (r === 1 ? 0.38 : 0.42));
        roundedRectPath(cr, cardX + pad + 18, ry + rowH * 0.32, titleW, Math.max(3, rowH * 0.26), 1.5);
        setTokenColor(cr, palette.inkPrimary, isActive ? (selected ? 0.92 : 0.65) : palette.inactiveAlpha);
        cr.fill();

        const badgeW = 20;
        roundedRectPath(cr, cardX + cardW - pad - badgeW - 4, ry + rowH * 0.26, badgeW, rowH * 0.48, 3);
        setTokenColor(cr, palette.controlSurface, isActive ? 0.30 : palette.inactiveAlpha * 0.4);
        cr.fill();
    }

    cr.restore();
}

/**
 * Factory creating the default Nomon Manager PreviewRegistry pre-populated
 * with built-in ecosystem renderers.
 *
 * @returns {PreviewRegistry}
 */
export function createNomonPreviewRegistry() {
    return new PreviewRegistry(drawGenericNomonPreview)
        .register('island@nomon.local', drawIslandPreview)
        .register('inset@nomon.local', drawInsetPreview)
        .register('file@nomon.local', drawFilePreview)
        .register('clip@nomon.local', drawClipPreview)
        .register('command@nomon.local', drawCommandPreview)
        .register('focus@nomon.local', drawFocusPreview)
        .register('shelf@nomon.local', drawShelfPreview)
        .register('salah@nomon.local', drawSalahPreview)
        .register('touchpad@nomon.local', drawTouchpadPreview);
}
