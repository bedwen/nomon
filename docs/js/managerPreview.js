/**
 * docs/js/managerPreview.js
 *
 * Interactive Nomon Manager Hub preview with top-level navigation
 * (Extensions, Integrations, Appearance, Shortcuts, Profiles & Backup,
 * Pill Editor), live Synergy defaults, embedded settings pages for all 8
 * extensions, and interactive previews for Shelf, Salah, and Touchpad.
 */

import {
    MANAGER_HUB_TABS,
    MANAGER_SETTINGS_DEFS,
    PROFILE_PRESETS,
    SHORTCUT_OVERVIEW_ITEMS,
    SYNERGY_PRESETS,
} from './presets.js?v=17';
import {replaceWithSvgMarkup} from './domHelpers.js?v=17';
import {
    renderSalahInteractive,
    renderShelfInteractive,
    renderTouchpadInteractive,
} from './extensionPreviews.js?v=17';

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
        mgrHubNav,
        mgrHubPanel,
        mgrExtensionsPane,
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

    const mgrRowMap = new Map();

    function createSwitchButton(checked, label, onToggle) {
        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'mgr-switch';
        sw.setAttribute('role', 'switch');
        sw.setAttribute('aria-checked', String(checked));
        sw.setAttribute('aria-label', label);
        sw.addEventListener('click', event => {
            event.stopPropagation();
            onToggle(event);
        });
        return sw;
    }

    function renderHubNav() {
        if (!mgrHubNav)
            return;
        mgrHubNav.textContent = '';
        for (const tab of MANAGER_HUB_TABS) {
            const active = state.managerHubTab === tab.id;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `mgr-hub-tab${active ? ' is-active' : ''}`;
            btn.setAttribute('role', 'tab');
            btn.setAttribute('aria-selected', String(active));
            btn.textContent = tab.label;
            btn.dataset.hubTab = tab.id;
            btn.addEventListener('click', () => {
                state.managerHubTab = tab.id;
                state.managerSettingsExtId = null;
                renderManager();
            });
            mgrHubNav.appendChild(btn);
        }
    }

    function makeHubCard(titleText, subtitleText) {
        const card = document.createElement('div');
        card.className = 'mgr-hero-card';
        const title = document.createElement('h3');
        title.textContent = titleText;
        card.appendChild(title);
        if (subtitleText) {
            const desc = document.createElement('p');
            desc.className = 'mgr-detail-desc';
            desc.textContent = subtitleText;
            card.appendChild(desc);
        }
        return card;
    }

    function renderEmbeddedSettingsPage(ext) {
        mgrHubPanel.textContent = '';
        const head = document.createElement('div');
        head.className = 'mgr-settings-head';

        const backBtn = document.createElement('button');
        backBtn.type = 'button';
        backBtn.className = 'mgr-btn';
        backBtn.textContent = '← Back to Extensions';
        backBtn.addEventListener('click', () => {
            state.managerSettingsExtId = null;
            renderManager();
        });

        const title = document.createElement('strong');
        title.textContent = `${ext.name} Settings`;
        head.append(backBtn, title);
        mgrHubPanel.appendChild(head);

        mgrHubPanel.appendChild(makeHubCard(
            `${ext.name} (${ext.uuid})`,
            'Embedded Libadwaita settings page inside Nomon Manager. Changes are isolated to this extension schema.'
        ));

        const list = document.createElement('div');
        list.className = 'mgr-boxed-list';
        const defs = MANAGER_SETTINGS_DEFS[ext.id] || [];
        const bucket = state.managerSettingsState[ext.id] || {};

        for (const def of defs) {
            const row = document.createElement('div');
            row.className = 'mgr-boxed-row';
            const copy = document.createElement('div');
            copy.className = 'mgr-row-copy';
            const label = document.createElement('span');
            label.textContent = def.label;
            const sub = document.createElement('small');
            sub.textContent = def.desc;
            copy.append(label, sub);

            const checked = Boolean(bucket[def.key]);
            const sw = createSwitchButton(checked, `Toggle ${def.label}`, () => {
                bucket[def.key] = !bucket[def.key];
                state.managerSettingsState[ext.id] = bucket;
                showToast(`${ext.name}: ${def.label} ${bucket[def.key] ? 'enabled' : 'disabled'}`);
                renderEmbeddedSettingsPage(ext);
            });
            row.append(copy, sw);
            list.appendChild(row);
        }
        mgrHubPanel.appendChild(list);

        if (ext.id === 'shelf' || ext.id === 'salah' || ext.id === 'touchpad') {
            const jumpRow = document.createElement('div');
            jumpRow.className = 'mgr-hub-actions';
            const jumpBtn = document.createElement('button');
            jumpBtn.type = 'button';
            jumpBtn.className = 'mgr-btn is-suggested';
            jumpBtn.textContent = `Open interactive ${ext.name} stage preview`;
            jumpBtn.addEventListener('click', () => applyScene(ext.id));
            jumpRow.appendChild(jumpBtn);
            mgrHubPanel.appendChild(jumpRow);
        }
    }

    function renderIntegrationsPanel() {
        mgrHubPanel.textContent = '';
        mgrHubPanel.appendChild(makeHubCard(
            'Integrations (Synergy)',
            'Optional local session D-Bus bridges between extensions. Shelf ↔ File and Clip ↔ Shelf default ON; Focus ↔ Inset and Salah ↔ Focus are opt-in (OFF).'
        ));

        const list = document.createElement('div');
        list.className = 'mgr-boxed-list';
        for (const bridge of SYNERGY_PRESETS) {
            const enabled = Boolean(state.synergyState[bridge.id]);
            const bothOn = bridge.companions.every(id => extensions.find(e => e.id === id)?.enabled);
            const row = document.createElement('div');
            row.className = 'mgr-boxed-row';

            const copy = document.createElement('div');
            copy.className = 'mgr-row-copy';
            const titleLine = document.createElement('div');
            titleLine.className = 'mgr-inline-title';
            const name = document.createElement('span');
            name.textContent = `${bridge.title} · ${bridge.pair}`;
            const pill = document.createElement('span');
            pill.className = `mgr-badge-pill${bothOn ? '' : ' is-muted'}`;
            pill.textContent = bothOn ? 'Ready' : 'Inactive';
            titleLine.append(name, pill);
            const desc = document.createElement('small');
            desc.textContent = bridge.desc;
            copy.append(titleLine, desc);

            const sw = createSwitchButton(enabled, `Toggle ${bridge.pair} (${bridge.title})`, () => {
                state.synergyState[bridge.id] = !state.synergyState[bridge.id];
                showToast(`${bridge.pair} (${bridge.title}) ${state.synergyState[bridge.id] ? 'ON' : 'OFF'}`);
                renderIntegrationsPanel();
            });
            sw.dataset.synergyId = bridge.id;
            row.append(copy, sw);
            list.appendChild(row);
        }
        mgrHubPanel.appendChild(list);
    }

    function renderAppearancePanel() {
        mgrHubPanel.textContent = '';
        mgrHubPanel.appendChild(makeHubCard(
            'Appearance',
            'Shared obsidian theme settings synced cleanly across Manager and active extensions.'
        ));

        const list = document.createElement('div');
        list.className = 'mgr-boxed-list';

        const syncRow = document.createElement('div');
        syncRow.className = 'mgr-boxed-row';
        const syncLabel = document.createElement('span');
        syncLabel.textContent = 'Sync with Desktop Theme';
        syncRow.append(syncLabel, createSwitchButton(state.appearanceSync, 'Sync with Desktop Theme', () => {
            state.appearanceSync = !state.appearanceSync;
            showToast(`Desktop theme sync ${state.appearanceSync ? 'enabled' : 'disabled'}`);
            renderAppearancePanel();
        }));
        list.appendChild(syncRow);

        const modeRow = document.createElement('div');
        modeRow.className = 'mgr-boxed-row';
        const modeLabel = document.createElement('span');
        modeLabel.textContent = 'Color Mode';
        const modeBtns = document.createElement('div');
        modeBtns.className = 'mgr-seg-group';
        for (const mode of ['System', 'Dark', 'Light']) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `mgr-btn${state.appearanceMode === mode.toLowerCase() ? ' is-suggested' : ''}`;
            btn.textContent = mode;
            btn.setAttribute('aria-pressed', String(state.appearanceMode === mode.toLowerCase()));
            btn.addEventListener('click', () => {
                state.appearanceMode = mode.toLowerCase();
                showToast(`Appearance mode: ${mode}`);
                renderAppearancePanel();
            });
            modeBtns.appendChild(btn);
        }
        modeRow.append(modeLabel, modeBtns);
        list.appendChild(modeRow);

        const surfRow = document.createElement('div');
        surfRow.className = 'mgr-boxed-row';
        const surfLabel = document.createElement('span');
        surfLabel.textContent = 'Surface Palette';
        const surfBtns = document.createElement('div');
        surfBtns.className = 'mgr-seg-group';
        for (const palette of ['Obsidian', 'Graphite', 'Midnight']) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `mgr-btn${state.appearanceSurface === palette ? ' is-suggested' : ''}`;
            btn.textContent = palette;
            btn.addEventListener('click', () => {
                state.appearanceSurface = palette;
                showToast(`Surface palette: ${palette}`);
                renderAppearancePanel();
            });
            surfBtns.appendChild(btn);
        }
        surfRow.append(surfLabel, surfBtns);
        list.appendChild(surfRow);

        mgrHubPanel.appendChild(list);
    }

    function renderShortcutsPanel() {
        mgrHubPanel.textContent = '';
        mgrHubPanel.appendChild(makeHubCard(
            'Shortcuts',
            'Human-readable shortcut overview across all modules. Status: 0 conflicts detected.'
        ));

        const list = document.createElement('div');
        list.className = 'mgr-boxed-list';
        for (const item of SHORTCUT_OVERVIEW_ITEMS) {
            const row = document.createElement('div');
            row.className = 'mgr-boxed-row';
            const copy = document.createElement('div');
            copy.className = 'mgr-row-copy';
            const action = document.createElement('span');
            action.textContent = `${item.module} · ${item.action}`;
            copy.appendChild(action);
            const kbd = document.createElement('kbd');
            kbd.className = 'suite-kbd';
            kbd.textContent = item.shortcut;
            row.append(copy, kbd);
            list.appendChild(row);
        }
        mgrHubPanel.appendChild(list);
    }

    function renderProfilesPanel() {
        mgrHubPanel.textContent = '';
        mgrHubPanel.appendChild(makeHubCard(
            'Profiles & Backup',
            'Apply starter extension profiles or export/import a local JSON settings backup.'
        ));

        const list = document.createElement('div');
        list.className = 'mgr-boxed-list';
        for (const profile of PROFILE_PRESETS) {
            const row = document.createElement('div');
            row.className = 'mgr-boxed-row';
            const copy = document.createElement('div');
            copy.className = 'mgr-row-copy';
            const name = document.createElement('span');
            name.textContent = profile.label;
            const sub = document.createElement('small');
            sub.textContent = profile.desc;
            copy.append(name, sub);
            const applyBtn = document.createElement('button');
            applyBtn.type = 'button';
            applyBtn.className = 'mgr-btn';
            applyBtn.textContent = 'Apply';
            applyBtn.addEventListener('click', () => {
                for (const ext of extensions) {
                    if (profile.id === 'minimal')
                        ext.enabled = ext.id === 'island' || ext.id === 'inset';
                    else if (profile.id === 'productivity')
                        ext.enabled = ext.id !== 'salah' && ext.id !== 'touchpad';
                    else
                        ext.enabled = true;
                }
                showToast(`Applied ${profile.label} profile`);
                state.managerHubTab = 'extensions';
                renderManager();
            });
            row.append(copy, applyBtn);
            list.appendChild(row);
        }
        mgrHubPanel.appendChild(list);

        const actions = document.createElement('div');
        actions.className = 'mgr-hub-actions';
        for (const label of ['Export JSON Backup', 'Import Backup', 'Copy Diagnostics']) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = label === 'Export JSON Backup' ? 'mgr-btn is-suggested' : 'mgr-btn';
            btn.textContent = label;
            btn.addEventListener('click', () => showToast(`${label} preview triggered`));
            actions.appendChild(btn);
        }
        mgrHubPanel.appendChild(actions);
    }

    function renderPillEditorPanel() {
        mgrHubPanel.textContent = '';
        mgrHubPanel.appendChild(makeHubCard(
            'Pill Editor',
            'Choose which modules appear inside the compact Nomon Island capsule. Changes sync live with the stage preview.'
        ));

        const list = document.createElement('div');
        list.className = 'mgr-boxed-list';
        for (const item of state.pillItems) {
            const row = document.createElement('div');
            row.className = 'mgr-boxed-row';
            const label = document.createElement('span');
            label.textContent = item.label;
            const sw = createSwitchButton(item.on, `Show ${item.label} in compact pill`, () => {
                item.on = !item.on;
                showToast(`${item.label} ${item.on ? 'shown' : 'hidden'} in compact pill`);
                renderPillEditorPanel();
            });
            row.append(label, sw);
            list.appendChild(row);
        }
        mgrHubPanel.appendChild(list);
    }

    function renderManager(options = {}) {
        const {focusTarget = null} = options;
        renderHubNav();

        const active = extensions.find(e => e.id === state.selectedMgrId) || extensions[0];
        const showingSettings = Boolean(state.managerSettingsExtId);
        const showingExtensionsHub = state.managerHubTab === 'extensions' && !showingSettings;

        if (mgrExtensionsPane)
            mgrExtensionsPane.hidden = !showingExtensionsHub;
        if (mgrHubPanel)
            mgrHubPanel.hidden = showingExtensionsHub;

        if (showingSettings && mgrHubPanel) {
            const targetExt = extensions.find(e => e.id === state.managerSettingsExtId) || active;
            renderEmbeddedSettingsPage(targetExt);
            return;
        }

        if (!showingExtensionsHub && mgrHubPanel) {
            if (state.managerHubTab === 'integrations')
                renderIntegrationsPanel();
            else if (state.managerHubTab === 'appearance')
                renderAppearancePanel();
            else if (state.managerHubTab === 'shortcuts')
                renderShortcutsPanel();
            else if (state.managerHubTab === 'profiles')
                renderProfilesPanel();
            else if (state.managerHubTab === 'pill-editor')
                renderPillEditorPanel();
            return;
        }

        const activeExtIds = new Set(extensions.map(ext => ext.id));
        for (const [id, entry] of mgrRowMap.entries()) {
            if (!activeExtIds.has(id)) {
                entry.row.remove();
                mgrRowMap.delete(id);
            }
        }
        for (const child of Array.from(mgrList.children)) {
            if (!activeExtIds.has(child.dataset.mgrRowId))
                child.remove();
        }

        let focusEl = null;

        extensions.forEach((ext, index) => {
            const isSelected = ext.id === active.id;
            let entry = mgrRowMap.get(ext.id);

            if (!entry) {
                const row = document.createElement('div');
                row.className = 'mgr-row';
                row.setAttribute('role', 'listitem');
                row.dataset.mgrRowId = ext.id;

                const selectBtn = document.createElement('button');
                selectBtn.type = 'button';
                selectBtn.className = 'mgr-row-select';
                selectBtn.dataset.mgrId = ext.id;

                const info = document.createElement('span');
                info.className = 'mgr-row-info';
                const name = document.createElement('span');
                name.className = 'mgr-row-name';
                name.textContent = ext.name;
                const meta = document.createElement('span');
                meta.className = 'mgr-row-meta';

                const status = document.createElement('span');
                status.className = 'mgr-row-status';
                status.textContent = 'Disabled';
                meta.appendChild(status);

                let badge = null;
                if (ext.badge) {
                    badge = document.createElement('span');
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
                    const currentIndex = extensions.findIndex(e => e.id === ext.id);
                    let nextIndex = -1;
                    if (event.key === 'ArrowDown')
                        nextIndex = (currentIndex + 1) % extensions.length;
                    else if (event.key === 'ArrowUp')
                        nextIndex = (currentIndex - 1 + extensions.length) % extensions.length;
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

                entry = {row, selectBtn, name, status, badge, sw};
                mgrRowMap.set(ext.id, entry);
            }

            const {row, selectBtn, name, status, sw} = entry;
            row.classList.toggle('is-selected', isSelected);
            selectBtn.setAttribute('aria-pressed', String(isSelected));
            selectBtn.setAttribute('tabindex', isSelected ? '0' : '-1');
            if (name.textContent !== ext.name)
                name.textContent = ext.name;
            status.hidden = ext.enabled;
            sw.setAttribute('aria-checked', String(ext.enabled));

            if (mgrList.children[index] !== row)
                mgrList.insertBefore(row, mgrList.children[index] || null);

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

        if (active.preview === 'shelf') {
            renderShelfInteractive(mgrPreviewBox, state, {
                compact: true,
                showToast,
                onChange: () => renderManager(),
            });
        } else if (active.preview === 'salah') {
            renderSalahInteractive(mgrPreviewBox, state, {
                compact: true,
                showToast,
                onChange: () => renderManager(),
            });
        } else if (active.preview === 'touchpad') {
            renderTouchpadInteractive(mgrPreviewBox, state, {
                compact: true,
                showToast,
                onChange: () => renderManager(),
            });
        } else {
            replaceWithSvgMarkup(mgrPreviewBox, buildManagerPreviewSvg(active.preview, active.enabled));
        }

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
                state.managerHubTab = 'shortcuts';
                state.managerSettingsExtId = null;
                renderManager();
                showToast('Keyboard Shortcuts (Ctrl + ? / F1): 0 conflicts across 8 extensions');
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
            if (!active)
                return;
            state.managerSettingsExtId = active.id;
            renderManager();
        });
        mgrCheckBtn.addEventListener('click', () => {
            showToast('make check passed: 0 errors, 0 warnings');
        });
    }

    return {renderManager, bindEvents};
}
