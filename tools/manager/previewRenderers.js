/**
 * tools/manager/previewRenderers.js
 *
 * Pure Cairo vector illustrations of a mini GNOME desktop tailored to each
 * Nomon ecosystem extension. Zero 3rd-party dependencies, zero external images,
 * and HiDPI-crisp at any scale factor.
 */

import cairo from 'cairo';

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI / 2;

/**
 * Adds a rounded rectangle path to the Cairo context.
 *
 * @param {cairo.Context} cr
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} r
 */
export function roundedRectPath(cr, x, y, w, h, r) {
    const radius = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - radius, y + radius, radius, -HALF_PI, 0);
    cr.arc(x + w - radius, y + h - radius, radius, 0, HALF_PI);
    cr.arc(x + radius, y + h - radius, radius, HALF_PI, Math.PI);
    cr.arc(x + radius, y + radius, radius, Math.PI, Math.PI + HALF_PI);
    cr.closePath();
}

/**
 * Safely applies a linear gradient when Cairo supports it, falling back to a solid fill.
 */
function fillLinearGradient(cr, x0, y0, x1, y1, stops) {
    if (typeof cairo.LinearGradient === 'function' && typeof cr.setSource === 'function') {
        const grad = new cairo.LinearGradient(x0, y0, x1, y1);
        for (const [offset, r, g, b, a = 1] of stops)
            grad.addColorStopRGBA(offset, r, g, b, a);
        cr.setSource(grad);
    } else {
        const [, r, g, b, a = 1] = stops[0];
        cr.setSourceRGBA(r, g, b, a);
    }
    cr.fill();
}

/**
 * Safely applies a radial glow orb to the desktop wallpaper backdrop.
 */
function drawGlowOrb(cr, cx, cy, radius, r, g, b, alpha) {
    if (typeof cairo.RadialGradient !== 'function' || typeof cr.setSource !== 'function')
        return;

    cr.save();
    const grad = new cairo.RadialGradient(cx, cy, 0, cx, cy, radius);
    grad.addColorStopRGBA(0, r, g, b, alpha);
    grad.addColorStopRGBA(1, r, g, b, 0);
    cr.setSource(grad);
    cr.arc(cx, cy, radius, 0, TWO_PI);
    cr.fill();
    cr.restore();
}

/**
 * Draws the shared rounded dark-glass mini GNOME desktop wallpaper backdrop.
 */
function drawWallpaperBackdrop(cr, w, h, accentRgb = [0.47, 0.68, 0.93]) {
    const [ar, ag, ab] = accentRgb;

    // Deep midnight slate-indigo wallpaper gradient
    roundedRectPath(cr, 0, 0, w, h, 14);
    fillLinearGradient(cr, 0, 0, w, h, [
        [0.0, 0.06, 0.08, 0.13, 1.0],
        [0.5, 0.09, 0.12, 0.20, 1.0],
        [1.0, 0.05, 0.07, 0.12, 1.0],
    ]);

    // Subtle ambient aurora glow orbs clipped inside desktop bounds
    cr.save();
    roundedRectPath(cr, 0, 0, w, h, 14);
    cr.clip();
    drawGlowOrb(cr, w * 0.22, h * 0.24, Math.max(w, h) * 0.42, ar, ag, ab, 0.20);
    drawGlowOrb(cr, w * 0.80, h * 0.72, Math.max(w, h) * 0.44, 0.35, 0.42, 0.85, 0.16);
    cr.restore();

    // Subtle hairline inner border around the mini display
    roundedRectPath(cr, 0.5, 0.5, w - 1, h - 1, 13.5);
    cr.setSourceRGBA(1, 1, 1, 0.10);
    cr.setLineWidth(1);
    cr.stroke();
}

/**
 * Draws a standard subtle GNOME top bar (used by extensions that keep the stock top bar).
 */
function drawStandardTopBar(cr, w, h) {
    const barH = Math.max(12, Math.round(h * 0.085));
    cr.save();
    roundedRectPath(cr, 0, 0, w, h, 14);
    cr.clip();

    cr.rectangle(0, 0, w, barH);
    cr.setSourceRGBA(0.03, 0.04, 0.06, 0.82);
    cr.fill();

    // Left Activities pill
    const pillH = Math.max(3.5, barH * 0.28);
    const pillY = (barH - pillH) / 2;
    roundedRectPath(cr, 10, pillY, 14, pillH, pillH / 2);
    cr.setSourceRGBA(1, 1, 1, 0.65);
    cr.fill();

    // Center clock pill
    roundedRectPath(cr, (w - 28) / 2, pillY, 28, pillH, pillH / 2);
    cr.setSourceRGBA(1, 1, 1, 0.82);
    cr.fill();

    // Right system status dots
    for (let i = 0; i < 3; i++) {
        cr.arc(w - 12 - i * 7, barH / 2, 1.8, 0, TWO_PI);
        cr.setSourceRGBA(1, 1, 1, 0.58);
        cr.fill();
    }

    cr.restore();
    return barH;
}

/**
 * Draws a miniature floating GNOME/Nomon glass dock centered at the bottom.
 */
function drawBottomDock(cr, w, h) {
    const dockH = Math.max(15, Math.round(h * 0.105));
    const iconSize = Math.max(8, Math.round(dockH * 0.56));
    const iconCount = 5;
    const gap = Math.max(5, Math.round(iconSize * 0.45));
    const padX = Math.max(8, Math.round(iconSize * 0.72));
    const dockW = padX * 2 + iconCount * iconSize + (iconCount - 1) * gap;
    const dockX = (w - dockW) / 2;
    const dockY = h - dockH - Math.max(7, Math.round(h * 0.04));

    // Glass pill backdrop
    roundedRectPath(cr, dockX, dockY, dockW, dockH, dockH / 2);
    cr.setSourceRGBA(0.05, 0.06, 0.09, 0.82);
    cr.fill();

    roundedRectPath(cr, dockX + 0.5, dockY + 0.5, dockW - 1, dockH - 1, (dockH - 1) / 2);
    cr.setSourceRGBA(1, 1, 1, 0.12);
    cr.setLineWidth(1);
    cr.stroke();

    const colors = [
        [0.47, 0.68, 0.93],
        [0.19, 0.82, 0.35],
        [0.98, 0.62, 0.22],
        [0.68, 0.48, 0.96],
        [0.95, 0.36, 0.42],
    ];

    const iconY = dockY + (dockH - iconSize) / 2;
    for (let i = 0; i < iconCount; i++) {
        const ix = dockX + padX + i * (iconSize + gap);
        const [r, g, b] = colors[i];
        roundedRectPath(cr, ix, iconY, iconSize, iconSize, Math.max(2.5, iconSize * 0.28));
        cr.setSourceRGBA(r, g, b, 0.88);
        cr.fill();

        if (i === 0 || i === 2) {
            cr.arc(ix + iconSize / 2, dockY + dockH - 2.2, 1.2, 0, TWO_PI);
            cr.setSourceRGBA(1, 1, 1, 0.85);
            cr.fill();
        }
    }

    return dockY;
}

/**
 * Draws a crisp dark-glass miniature application window card.
 */
function drawMiniWindow(cr, x, y, w, h, {
    active = false,
    accentRgb = [0.47, 0.68, 0.93],
    radius = 8,
    contentLines = 3,
} = {}) {
    const [ar, ag, ab] = accentRgb;
    const headerH = Math.max(12, Math.min(18, h * 0.19));

    // Soft drop shadow
    roundedRectPath(cr, x, y + 3, w, h, radius);
    cr.setSourceRGBA(0, 0, 0, active ? 0.36 : 0.22);
    cr.fill();

    // Window body
    roundedRectPath(cr, x, y, w, h, radius);
    cr.setSourceRGBA(0.09, 0.10, 0.14, active ? 0.94 : 0.80);
    cr.fill();

    // Window header tint
    cr.save();
    roundedRectPath(cr, x, y, w, h, radius);
    cr.clip();
    cr.rectangle(x, y, w, headerH);
    cr.setSourceRGBA(1, 1, 1, active ? 0.06 : 0.035);
    cr.fill();
    cr.restore();

    // Window header control dots
    const dotY = y + headerH / 2;
    const dotR = Math.max(1.8, Math.min(2.6, headerH * 0.16));
    const dotColors = active
        ? [[1.0, 0.37, 0.34, 0.9], [1.0, 0.74, 0.18, 0.9], [0.19, 0.82, 0.35, 0.9]]
        : [[1, 1, 1, 0.24], [1, 1, 1, 0.20], [1, 1, 1, 0.16]];

    for (let i = 0; i < 3; i++) {
        const [r, g, b, a] = dotColors[i];
        cr.arc(x + 9 + i * (dotR * 3.1), dotY, dotR, 0, TWO_PI);
        cr.setSourceRGBA(r, g, b, a);
        cr.fill();
    }

    // Subtle skeleton content bars inside window
    const padX = Math.max(8, w * 0.09);
    const startY = y + headerH + Math.max(7, h * 0.09);
    const barH = Math.max(3, Math.min(5, h * 0.055));
    const lineGap = barH + Math.max(4, h * 0.055);
    const widths = [0.62, 0.82, 0.48, 0.70];

    for (let i = 0; i < contentLines; i++) {
        const ly = startY + i * lineGap;
        if (ly + barH > y + h - 6)
            break;
        const lw = Math.max(12, (w - padX * 2) * widths[i % widths.length]);
        roundedRectPath(cr, x + padX, ly, lw, barH, barH / 2);
        if (i === 0 && active)
            cr.setSourceRGBA(ar, ag, ab, 0.48);
        else
            cr.setSourceRGBA(1, 1, 1, active ? 0.16 : 0.10);
        cr.fill();
    }

    // Crisp hairline border (accented on active window)
    roundedRectPath(cr, x + 0.5, y + 0.5, w - 1, h - 1, Math.max(1, radius - 0.5));
    if (active) {
        cr.setSourceRGBA(ar, ag, ab, 0.72);
        cr.setLineWidth(1.4);
    } else {
        cr.setSourceRGBA(1, 1, 1, 0.10);
        cr.setLineWidth(1);
    }
    cr.stroke();
}

/**
 * Preview renderer for `island@nomon.local`:
 * Mini GNOME desktop featuring the floating Dynamic Island dark-glass capsule
 * centered at the top with workspace pills, media dot, and clock motif.
 *
 * @param {cairo.Context} cr
 * @param {number} width
 * @param {number} height
 */
export function drawIslandPreview(cr, width, height) {
    if (width <= 0 || height <= 0)
        return;

    const accent = [0.47, 0.68, 0.93];
    drawWallpaperBackdrop(cr, width, height, accent);

    // Floating background & foreground mini windows
    const dockY = drawBottomDock(cr, width, height);
    const topSpace = Math.max(26, height * 0.21);
    const availH = Math.max(36, dockY - topSpace - 8);

    drawMiniWindow(
        cr,
        width * 0.09,
        topSpace + availH * 0.12,
        width * 0.44,
        availH * 0.76,
        {active: false, accentRgb: accent, contentLines: 3}
    );
    drawMiniWindow(
        cr,
        width * 0.42,
        topSpace + availH * 0.03,
        width * 0.49,
        availH * 0.85,
        {active: true, accentRgb: accent, contentLines: 4}
    );

    // Signature floating Nomon Dynamic Island capsule centered at top
    const pillW = Math.max(94, Math.min(width * 0.46, 178));
    const pillH = Math.max(16, Math.min(height * 0.115, 22));
    const pillX = (width - pillW) / 2;
    const pillY = Math.max(7, height * 0.045);
    const pillR = pillH / 2;

    // Subtle glow behind the floating island
    roundedRectPath(cr, pillX - 2, pillY + 2, pillW + 4, pillH + 2, pillR + 2);
    cr.setSourceRGBA(0, 0, 0, 0.46);
    cr.fill();

    // Obsidian capsule body matching .nomon-island-pill (#0a0a0c)
    roundedRectPath(cr, pillX, pillY, pillW, pillH, pillR);
    cr.setSourceRGBA(0.04, 0.04, 0.05, 0.98);
    cr.fill();

    // Hairline glass rim
    roundedRectPath(cr, pillX + 0.5, pillY + 0.5, pillW - 1, pillH - 1, pillR - 0.5);
    cr.setSourceRGBA(1, 1, 1, 0.16);
    cr.setLineWidth(1);
    cr.stroke();

    const midY = pillY + pillH / 2;

    // Left workspace dots (active elongated pill + inactive dots)
    const wsStartX = pillX + 10;
    roundedRectPath(cr, wsStartX, midY - 2, 10, 4, 2);
    cr.setSourceRGBA(1, 1, 1, 0.92);
    cr.fill();

    cr.arc(wsStartX + 14.5, midY, 1.8, 0, TWO_PI);
    cr.setSourceRGBA(1, 1, 1, 0.35);
    cr.fill();

    cr.arc(wsStartX + 20, midY, 1.8, 0, TWO_PI);
    cr.setSourceRGBA(1, 1, 1, 0.25);
    cr.fill();

    // Center clock motif
    const clockW = Math.max(20, pillW * 0.20);
    roundedRectPath(cr, (width - clockW) / 2, midY - 2.2, clockW, 4.4, 2.2);
    cr.setSourceRGBA(0.96, 0.96, 0.98, 0.90);
    cr.fill();

    // Right active media dot (emerald #30d158) + quick status pill
    const rightEnd = pillX + pillW - 10;
    roundedRectPath(cr, rightEnd - 14, midY - 2.5, 14, 5, 2.5);
    cr.setSourceRGBA(0.47, 0.68, 0.93, 0.45);
    cr.fill();

    cr.arc(rightEnd - 21, midY, 2.6, 0, TWO_PI);
    cr.setSourceRGBA(0.19, 0.82, 0.35, 0.96);
    cr.fill();
}

/**
 * Preview renderer for `inset@nomon.local`:
 * Mini GNOME desktop illustrating macOS-style padded floating windows with
 * uniform outer/inner margins and an accent border on the focused window.
 *
 * @param {cairo.Context} cr
 * @param {number} width
 * @param {number} height
 */
export function drawInsetPreview(cr, width, height) {
    if (width <= 0 || height <= 0)
        return;

    const accent = [0.47, 0.68, 0.93];
    drawWallpaperBackdrop(cr, width, height, accent);
    const barH = drawStandardTopBar(cr, width, height);
    const dockY = drawBottomDock(cr, width, height);

    const outerPad = Math.max(12, Math.round(Math.min(width, height) * 0.085));
    const innerGap = Math.max(8, Math.round(outerPad * 0.65));

    const areaX = outerPad;
    const areaY = barH + outerPad * 0.72;
    const areaW = Math.max(40, width - outerPad * 2);
    const areaH = Math.max(36, dockY - areaY - outerPad * 0.65);

    // Subtle inset boundary guide frame
    roundedRectPath(cr, areaX - 3, areaY - 3, areaW + 6, areaH + 6, 10);
    cr.setSourceRGBA(0.47, 0.68, 0.93, 0.22);
    cr.setLineWidth(1);
    if (typeof cr.setDash === 'function')
        cr.setDash([4, 4], 0);
    cr.stroke();
    if (typeof cr.setDash === 'function')
        cr.setDash([], 0);

    // Two evenly padded floating windows
    const leftW = (areaW - innerGap) * 0.56;
    const rightW = areaW - innerGap - leftW;

    drawMiniWindow(cr, areaX, areaY, leftW, areaH, {
        active: true,
        accentRgb: accent,
        radius: 9,
        contentLines: 4,
    });

    drawMiniWindow(cr, areaX + leftW + innerGap, areaY, rightW, areaH, {
        active: false,
        accentRgb: accent,
        radius: 9,
        contentLines: 3,
    });
}

/**
 * Preview renderer for `frame@nomon.local`:
 * Mini GNOME desktop illustrating gap-aware tiling with crisp uniform outer/inner
 * margins and an active accent frame on the primary focused tile.
 *
 * @param {cairo.Context} cr
 * @param {number} width
 * @param {number} height
 */
export function drawFramePreview(cr, width, height) {
    if (width <= 0 || height <= 0)
        return;

    const accent = [0.52, 0.72, 0.98];
    drawWallpaperBackdrop(cr, width, height, accent);
    const barH = drawStandardTopBar(cr, width, height);
    const dockY = drawBottomDock(cr, width, height);

    const outerGap = Math.max(10, Math.round(Math.min(width, height) * 0.068));
    const tileGap = Math.max(6, Math.round(outerGap * 0.62));

    const areaX = outerGap;
    const areaY = barH + outerGap * 0.75;
    const areaW = Math.max(40, width - outerGap * 2);
    const areaH = Math.max(36, dockY - areaY - outerGap * 0.7);

    const leftW = (areaW - tileGap) * 0.54;
    const rightW = areaW - tileGap - leftW;
    const rightTopH = (areaH - tileGap) * 0.52;
    const rightBotH = areaH - tileGap - rightTopH;

    // Primary left tile (focused with accent border)
    drawMiniWindow(cr, areaX, areaY, leftW, areaH, {
        active: true,
        accentRgb: accent,
        radius: 8,
        contentLines: 4,
    });

    // Secondary stacked right tiles
    const rightX = areaX + leftW + tileGap;
    drawMiniWindow(cr, rightX, areaY, rightW, rightTopH, {
        active: false,
        accentRgb: accent,
        radius: 8,
        contentLines: 2,
    });
    drawMiniWindow(cr, rightX, areaY + rightTopH + tileGap, rightW, rightBotH, {
        active: false,
        accentRgb: accent,
        radius: 8,
        contentLines: 2,
    });
}

/**
 * Generic fallback preview renderer for any future or custom `@nomon.local` extension.
 *
 * @param {cairo.Context} cr
 * @param {number} width
 * @param {number} height
 */
export function drawGenericNomonPreview(cr, width, height) {
    if (width <= 0 || height <= 0)
        return;

    const accent = [0.47, 0.68, 0.93];
    drawWallpaperBackdrop(cr, width, height, accent);
    const barH = drawStandardTopBar(cr, width, height);
    const dockY = drawBottomDock(cr, width, height);

    const winW = width * 0.62;
    const winH = Math.max(34, (dockY - barH) * 0.66);
    const winX = (width - winW) / 2;
    const winY = barH + ((dockY - barH) - winH) / 2;

    drawMiniWindow(cr, winX, winY, winW, winH, {
        active: true,
        accentRgb: accent,
        radius: 9,
        contentLines: 3,
    });

    // Subtle Nomon glass capsule highlight badge in the bottom-right of the preview
    const badgeW = 46;
    const badgeH = 14;
    const badgeX = width - badgeW - 10;
    const badgeY = barH + 8;

    roundedRectPath(cr, badgeX, badgeY, badgeW, badgeH, badgeH / 2);
    cr.setSourceRGBA(0.05, 0.06, 0.09, 0.88);
    cr.fill();

    roundedRectPath(cr, badgeX + 0.5, badgeY + 0.5, badgeW - 1, badgeH - 1, (badgeH - 1) / 2);
    cr.setSourceRGBA(0.47, 0.68, 0.93, 0.55);
    cr.setLineWidth(1);
    cr.stroke();

    cr.arc(badgeX + 9, badgeY + badgeH / 2, 2.5, 0, TWO_PI);
    cr.setSourceRGBA(0.47, 0.68, 0.93, 0.95);
    cr.fill();

    roundedRectPath(cr, badgeX + 15, badgeY + badgeH / 2 - 1.8, 22, 3.6, 1.8);
    cr.setSourceRGBA(1, 1, 1, 0.78);
    cr.fill();
}
