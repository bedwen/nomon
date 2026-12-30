/**
 * docs/js/managerPreview.js
 *
 * Interactive Nomon Manager split-view preview matching the GTK 4 / Libadwaita
 * app with SVG extension previews, roving tabindex, and switch controls.
 */

import {replaceWithSvgMarkup} from './domHelpers.js?v=15';

export function buildManagerPreviewSvg(kind, isActive) {
    const a = isActive ? '1' : '0.42';
    const accent = isActive ? '#78aeed' : 'rgba(245,245,247,0.45)';
    const pillStroke = isActive ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.12)';
    const base = `
        <rect width="440" height="176" rx="12" fill="#0d0f14"/>
        <rect x="0" y="0" width="440" height="176" rx="12" fill="url(#mgrBgGrad)"/>
        <defs><radialGradient id="mgrBgGrad" cx="50%" cy="105%" r="85%"><stop offset="0%" stop-color="#1b2230"/><stop offset="100%" stop-color="#0b0c10"/></radialGradient></defs>
        <rect x="166" y="152" width="108" height="14" rx="7" fill="rgba(255,255,255,0.08)"/>
        <rect x="195" y="156" width="8" height="6" rx="2" fill="rgba(255,255,255,0.22)"/>
        <rect x="209" y="156" width="8" height="6" rx="2" fill="rgba(255,255,255,0.22)"/>
        <rect x="223" y="156" width="8" height="6" rx="2" fill="rgba(255,255,255,0.22)"/>
        <rect x="237" y="156" width="8" height="6" rx="2" fill="rgba(255,255,255,0.22)"/>
    `;

    if (kind === 'island') {
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <rect x="52" y="48" width="184" height="90" rx="9" fill="rgba(255,255,255,0.04)" stroke="rgba(255,255,255,0.07)"/>
            <rect x="158" y="40" width="224" height="98" rx="10" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.12)"/>
            <rect x="148" y="10" width="144" height="22" rx="11" fill="#0a0a0c" stroke="${pillStroke}" stroke-width="1.2"/>
            <rect x="158" y="18" width="14" height="6" rx="3" fill="#ffffff" opacity="${a}"/>
            <circle cx="177" cy="21" r="2.2" fill="rgba(245,245,247,0.36)"/>
            <rect x="204" y="18" width="32" height="6" rx="3" fill="#ffffff" opacity="${a}"/>
            <rect x="260" y="17" width="2.2" height="8" rx="1.1" fill="#f5f5f7" opacity="${a}"/>
            <rect x="264.5" y="15" width="2.2" height="12" rx="1.1" fill="#f5f5f7" opacity="${a}"/>
            <rect x="269" y="18" width="2.2" height="6" rx="1.1" fill="#f5f5f7" opacity="${a}"/>
            <circle cx="280" cy="21" r="3" fill="${accent}"/>
        </svg>`;
    }
    if (kind === 'inset') {
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <rect x="0" y="0" width="440" height="14" fill="rgba(0,0,0,0.45)"/>
            <rect x="26" y="24" width="190" height="118" rx="9" fill="rgba(255,255,255,0.06)" stroke="${isActive ? 'rgba(120,174,237,0.55)' : 'rgba(255,255,255,0.10)'}"/>
            <rect x="226" y="24" width="188" height="54" rx="9" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.09)"/>
            <rect x="226" y="88" width="188" height="54" rx="9" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.09)"/>
        </svg>`;
    }
    if (kind === 'file') {
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <circle cx="220" cy="82" r="54" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="22" stroke-dasharray="60 8"/>
            <circle cx="220" cy="82" r="54" fill="none" stroke="#ffffff" stroke-width="22" stroke-dasharray="58 282" transform="rotate(-90 220 82)" opacity="${a}"/>
            <rect x="190" y="72" width="60" height="20" rx="10" fill="#0a0a0c" stroke="${pillStroke}"/>
            <rect x="204" y="80" width="32" height="4" rx="2" fill="#f5f5f7" opacity="${a}"/>
        </svg>`;
    }
    if (kind === 'clip') {
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <rect x="136" y="22" width="168" height="118" rx="14" fill="#0a0a0c" stroke="${pillStroke}"/>
            <rect x="148" y="34" width="144" height="18" rx="6" fill="rgba(255,255,255,0.07)"/>
            <rect x="148" y="60" width="144" height="20" rx="6" fill="#ffffff" opacity="${a}"/>
            <rect x="156" y="65" width="10" height="10" rx="2.5" fill="#0a0a0c" opacity="0.75"/>
            <rect x="172" y="68" width="84" height="4" rx="2" fill="#0a0a0c" opacity="0.8"/>
            <rect x="148" y="86" width="144" height="20" rx="6" fill="rgba(255,255,255,0.06)"/>
            <rect x="156" y="91" width="10" height="10" rx="2.5" fill="${accent}"/>
            <rect x="172" y="94" width="76" height="4" rx="2" fill="#f5f5f7" opacity="0.7"/>
            <rect x="148" y="112" width="144" height="18" rx="6" fill="rgba(255,255,255,0.06)"/>
        </svg>`;
    }
    if (kind === 'shelf') {
        const slots = [
            {label: 'spec.pdf', filled: true},
            {label: 'gnome.org', filled: true},
            {label: 'shot.png', filled: true},
            {label: 'Drop here', hover: true},
            {label: 'Slot 5', filled: false},
        ];
        const slotsSvg = slots.map((slot, i) => {
            const sx = 68 + i * 62;
            const isHover = isActive && Boolean(slot.hover);
            const bg = isHover
                ? 'rgba(120,174,237,0.22)'
                : (slot.filled ? 'rgba(255,255,255,0.09)' : 'rgba(255,255,255,0.04)');
            const stroke = isHover ? accent : 'rgba(255,255,255,0.12)';
            const iconFill = isHover
                ? accent
                : (slot.filled ? '#f5f5f7' : 'rgba(245,245,247,0.35)');
            const iconOpacity = isActive ? (slot.filled || isHover ? '0.88' : '0.45') : '0.32';
            const labelFill = slot.filled || isHover ? '#f5f5f7' : 'rgba(245,245,247,0.48)';
            const labelOpacity = isActive ? (slot.filled || isHover ? '1' : '0.68') : '0.38';
            return `
                <rect x="${sx}" y="48" width="56" height="44" rx="8" fill="${bg}" stroke="${stroke}" stroke-width="${isHover ? '1.2' : '0.8'}" opacity="${a}"/>
                <rect x="${sx + 22}" y="58" width="12" height="10" rx="2.5" fill="${iconFill}" opacity="${iconOpacity}"/>
                <text x="${sx + 28}" y="82" text-anchor="middle" fill="${labelFill}" opacity="${labelOpacity}" font-size="6.8" font-weight="600" font-family="ui-sans-serif, sans-serif">${slot.label}</text>
            `;
        }).join('');
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <rect x="34" y="102" width="230" height="48" rx="9" fill="rgba(255,255,255,0.04)" stroke="rgba(255,255,255,0.07)"/>
            <rect x="160" y="10" width="120" height="22" rx="11" fill="#0a0a0c" stroke="${pillStroke}" stroke-width="1.1"/>
            <rect x="196" y="18" width="48" height="5" rx="2.5" fill="#ffffff" opacity="${isActive ? '0.88' : '0.42'}"/>
            <rect x="54" y="38" width="332" height="64" rx="13" fill="#0a0a0c" stroke="${pillStroke}" stroke-width="1.1"/>
            ${slotsSvg}
        </svg>`;
    }
    if (kind === 'touchpad') {
        const tiles = [
            {x: 158, y: 66, active: false},
            {x: 200, y: 66, active: true},
            {x: 242, y: 66, active: false},
            {x: 158, y: 98, active: false},
            {x: 200, y: 98, active: false},
            {x: 242, y: 98, active: false},
        ];
        const tilesSvg = tiles.map(t => {
            const bg = isActive && t.active ? 'rgba(120,174,237,0.22)' : 'rgba(255,255,255,0.06)';
            const stroke = isActive && t.active ? accent : 'rgba(255,255,255,0.12)';
            return `<rect x="${t.x}" y="${t.y}" width="38" height="26" rx="6" fill="${bg}" stroke="${stroke}" stroke-width="${isActive && t.active ? '1.1' : '0.8'}" opacity="${a}"/>`;
        }).join('');
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <rect x="118" y="34" width="204" height="114" rx="14" fill="#0a0a0c" stroke="${pillStroke}" stroke-width="1.2"/>
            <rect x="130" y="54" width="18" height="74" rx="9" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.10)"/>
            <rect x="134" y="84" width="10" height="40" rx="5" fill="${accent}" opacity="${a}"/>
            <rect x="292" y="54" width="18" height="74" rx="9" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.10)"/>
            <rect x="296" y="72" width="10" height="52" rx="5" fill="#ffffff" opacity="${isActive ? '0.86' : '0.45'}"/>
            <rect x="166" y="44" width="108" height="12" rx="6" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.10)"/>
            <rect x="166" y="130" width="108" height="10" rx="5" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.10)"/>
            ${tilesSvg}
            <circle cx="219" cy="79" r="3.5" fill="#ffffff" opacity="${isActive ? '0.95' : '0.45'}"/>
        </svg>`;
    }
    if (kind === 'salah') {
        const prayers = [
            {name: 'Fajr', time: '05:14'},
            {name: 'Dhuhr', time: '12:22'},
            {name: 'Asr', time: '15:38', active: true},
            {name: 'Maghrib', time: '18:04'},
            {name: 'Isha', time: '19:28'},
        ];
        const slotsSvg = prayers.map((slot, i) => {
            const sx = 92 + i * 52;
            const isCurrent = isActive && slot.active;
            const bg = isCurrent ? '#ffffff' : 'rgba(255,255,255,0.06)';
            const labelFill = isCurrent ? 'rgba(10,10,12,0.72)' : 'rgba(245,245,247,0.58)';
            const timeFill = isCurrent ? '#0a0a0c' : '#f5f5f7';
            return `
                <rect x="${sx}" y="70" width="46" height="32" rx="7" fill="${bg}" opacity="${isCurrent ? '0.98' : a}"/>
                <text x="${sx + 23}" y="82" text-anchor="middle" fill="${labelFill}" font-size="6.8" font-weight="600" font-family="ui-sans-serif, sans-serif">${slot.name}</text>
                <text x="${sx + 23}" y="94" text-anchor="middle" fill="${timeFill}" font-size="7.6" font-weight="700" font-family="ui-sans-serif, sans-serif" opacity="${isCurrent ? '1' : a}">${slot.time}</text>
            `;
        }).join('');
        return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
            <rect x="64" y="76" width="312" height="64" rx="10" fill="rgba(255,255,255,0.035)" stroke="rgba(255,255,255,0.06)"/>
            <rect x="66" y="10" width="308" height="114" rx="15" fill="#0a0a0c" stroke="${pillStroke}" stroke-width="1.1"/>
            <rect x="80" y="20" width="66" height="5" rx="2.5" fill="#ffffff" opacity="${isActive ? '0.85' : '0.42'}"/>
            <circle cx="356" cy="22.5" r="3.2" fill="rgba(255,255,255,0.14)"/>
            <circle cx="345" cy="22.5" r="3.2" fill="rgba(255,255,255,0.14)"/>
            <circle cx="334" cy="22.5" r="3.2" fill="rgba(255,255,255,0.14)"/>
            <rect x="80" y="34" width="280" height="78" rx="10" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.08)"/>
            <rect x="92" y="44" width="84" height="4.5" rx="2.25" fill="#f5f5f7" opacity="${isActive ? '0.88' : '0.45'}"/>
            <rect x="92" y="53" width="64" height="3.5" rx="1.75" fill="rgba(245,245,247,0.52)" opacity="${a}"/>
            <rect x="286" y="43" width="62" height="13" rx="6.5" fill="rgba(255,255,255,0.09)"/>
            <rect x="297" y="48" width="40" height="3.2" rx="1.6" fill="rgba(245,245,247,0.82)" opacity="${a}"/>
            ${slotsSvg}
        </svg>`;
    }
    // focus
    return `<svg viewBox="0 0 440 176" xmlns="http://www.w3.org/2000/svg">${base}
        <rect x="92" y="44" width="256" height="94" rx="10" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.10)"/>
        <circle cx="220" cy="91" r="24" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="4.5"/>
        <circle cx="220" cy="91" r="24" fill="none" stroke="${accent}" stroke-width="4.5" stroke-dasharray="106 50" transform="rotate(-90 220 91)"/>
        <rect x="116" y="10" width="112" height="22" rx="11" fill="#0a0a0c" stroke="rgba(255,255,255,0.18)"/>
        <rect x="154" y="18" width="36" height="6" rx="3" fill="#ffffff" opacity="0.82"/>
        <rect x="236" y="10" width="88" height="22" rx="11" fill="#0a0a0c" stroke="${pillStroke}" stroke-width="1.2"/>
        <circle cx="250" cy="21" r="3" fill="#ffffff" opacity="${a}"/>
        <rect x="259" y="18" width="32" height="6" rx="3" fill="#ffffff" opacity="${a}"/>
        <circle cx="308" cy="21" r="4" fill="rgba(255,255,255,0.28)"/>
    </svg>`;
}

export function createManagerController({
    state,
    extensions,
    elements,
    showToast,
    applyScene,
    restoreFocusSafely,
    getActiveSceneTab,
    islandCompactBtn,
}) {
    const {
        mgrList,
        mgrDetailTitle,
        mgrBadgePill,
        mgrDetailId,
        mgrDetailStatus,
        mgrPreviewBox,
        mgrDetailDesc,
        mgrDetailSwitch,
        mgrRefreshBtn,
        mgrInstallAllBtn,
        mgrUpdateAllBtn,
        mgrShortcutsBtn,
        mgrCloseBtn,
        mgrUpdateBtn,
        mgrUninstallBtn,
        mgrPrefsBtn,
        mgrCheckBtn,
    } = elements;

    function renderManager(options = {}) {
        const {focusTarget = null} = options;
        mgrList.textContent = '';

        const active = extensions.find(e => e.id === state.selectedMgrId) || extensions[0];
        let focusEl = null;

        extensions.forEach((ext, index) => {
            const isSelected = ext.id === active.id;
            const row = document.createElement('div');
            row.className = `mgr-row${isSelected ? ' is-selected' : ''}`;
            row.setAttribute('role', 'listitem');

            const selectBtn = document.createElement('button');
            selectBtn.type = 'button';
            selectBtn.className = 'mgr-row-select';
            selectBtn.setAttribute('aria-pressed', String(isSelected));
            selectBtn.setAttribute('tabindex', isSelected ? '0' : '-1');
            selectBtn.dataset.mgrId = ext.id;

            const info = document.createElement('span');
            info.className = 'mgr-row-info';
            const name = document.createElement('span');
            name.className = 'mgr-row-name';
            name.textContent = ext.name;
            const meta = document.createElement('span');
            meta.className = 'mgr-row-meta';
            if (!ext.enabled) {
                const status = document.createElement('span');
                status.className = 'mgr-row-status';
                status.textContent = 'Disabled';
                meta.appendChild(status);
            }
            if (ext.badge) {
                const badge = document.createElement('span');
                badge.className = 'mgr-badge-pill';
                badge.textContent = ext.badge;
                meta.appendChild(badge);
            }
            const version = document.createElement('span');
            version.className = 'mgr-row-version';
            version.textContent = 'v1';
            meta.appendChild(version);
            info.appendChild(name);
            info.appendChild(meta);
            selectBtn.appendChild(info);

            selectBtn.addEventListener('click', event => {
                event.stopPropagation();
                const isKeyboard = event.detail === 0;
                state.selectedMgrId = ext.id;
                renderManager(isKeyboard ? {focusTarget: {kind: 'select', id: ext.id}} : {});
            });
            selectBtn.addEventListener('keydown', event => {
                let nextIndex = -1;
                if (event.key === 'ArrowDown')
                    nextIndex = (index + 1) % extensions.length;
                else if (event.key === 'ArrowUp')
                    nextIndex = (index - 1 + extensions.length) % extensions.length;
                else if (event.key === 'Home')
                    nextIndex = 0;
                else if (event.key === 'End')
                    nextIndex = extensions.length - 1;

                if (nextIndex >= 0) {
                    event.preventDefault();
                    const nextExt = extensions[nextIndex];
                    state.selectedMgrId = nextExt.id;
                    renderManager({focusTarget: {kind: 'select', id: nextExt.id}});
                    return;
                }

                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    state.selectedMgrId = ext.id;
                    renderManager({focusTarget: {kind: 'select', id: ext.id}});
                }
            });
            row.appendChild(selectBtn);

            const sw = document.createElement('button');
            sw.type = 'button';
            sw.className = 'mgr-switch';
            sw.setAttribute('role', 'switch');
            sw.setAttribute('aria-checked', String(ext.enabled));
            sw.setAttribute('aria-label', `Toggle ${ext.name}`);
            sw.addEventListener('click', event => {
                event.stopPropagation();
                const isKeyboard = event.detail === 0;
                ext.enabled = !ext.enabled;
                showToast(`${ext.name} ${ext.enabled ? 'enabled' : 'disabled'}`);
                renderManager(isKeyboard ? {focusTarget: {kind: 'switch', id: ext.id}} : {});
            });
            row.appendChild(sw);

            row.addEventListener('click', event => {
                if (event.target !== row)
                    return;
                state.selectedMgrId = ext.id;
                renderManager();
            });
            mgrList.appendChild(row);

            if (focusTarget?.kind === 'select' && focusTarget.id === ext.id)
                focusEl = selectBtn;
            else if (focusTarget?.kind === 'switch' && focusTarget.id === ext.id)
                focusEl = sw;
        });

        mgrDetailTitle.textContent = active.name;
        mgrBadgePill.hidden = !active.badge;
        mgrBadgePill.textContent = active.badge || '';
        mgrDetailId.textContent = active.uuid;
        mgrDetailStatus.hidden = active.enabled;
        mgrDetailStatus.textContent = active.enabled ? '' : 'Disabled';
        mgrDetailDesc.textContent = active.desc;
        mgrDetailSwitch.setAttribute('aria-checked', String(active.enabled));
        replaceWithSvgMarkup(mgrPreviewBox, buildManagerPreviewSvg(active.preview, active.enabled));

        if (focusEl)
            focusEl.focus();
    }

    function bindEvents() {
        mgrDetailSwitch.addEventListener('click', () => {
            const active = extensions.find(e => e.id === state.selectedMgrId);
            if (!active)
                return;
            active.enabled = !active.enabled;
            showToast(`${active.name} ${active.enabled ? 'enabled' : 'disabled'}`);
            renderManager();
        });
        mgrRefreshBtn.addEventListener('click', () => showToast('Refreshed extensions from GNOME Shell'));
        mgrInstallAllBtn.addEventListener('click', () => showToast(`All ${extensions.length} extensions are up to date`));
        if (mgrUpdateAllBtn) {
            mgrUpdateAllBtn.addEventListener('click', () => {
                showToast('Offline package cache checked: all extensions up to date');
            });
        }
        if (mgrShortcutsBtn) {
            mgrShortcutsBtn.addEventListener('click', () => {
                showToast('Keyboard Shortcuts (Ctrl+? / F1): 0 conflicts across 8 extensions');
            });
        }
        mgrCloseBtn.addEventListener('click', () => {
            applyScene('focus');
            restoreFocusSafely(getActiveSceneTab(), islandCompactBtn);
        });
        mgrUpdateBtn.addEventListener('click', () => {
            const active = extensions.find(e => e.id === state.selectedMgrId);
            showToast(`${active?.name || 'Extension'} updated`);
        });
        mgrUninstallBtn.addEventListener('click', () => {
            const active = extensions.find(e => e.id === state.selectedMgrId);
            showToast(`Uninstall confirmation opened for ${active?.name || 'extension'}`);
        });
        mgrPrefsBtn.addEventListener('click', () => {
            const active = extensions.find(e => e.id === state.selectedMgrId);
            showToast(`Opened ${active?.name || 'Nomon'} preferences`);
        });
        mgrCheckBtn.addEventListener('click', () => {
            showToast('make check passed: 0 errors, 0 warnings');
        });
    }

    return {renderManager, bindEvents};
}
