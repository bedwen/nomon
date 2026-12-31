/**
 * docs/js/installSelector.js
 *
 * Interactive extension install command builder synchronizing checkboxes,
 * Core / All / None presets, copy target, and summary copy.
 */

import {
    ALL_INSTALL_EXTS,
    CORE_INSTALL_EXTS,
    EXPERIMENTAL_INSTALL_EXTS,
    INSTALL_CLONE_PREFIX,
} from './presets.js?v=17';

export function initInstallSelector() {
    const selector = document.getElementById('installSelector');
    const cmdEl = document.getElementById('installCmd');
    const copyBtn = document.getElementById('installCopyBtn');
    const summaryEl = document.getElementById('installSummary');
    const installLine = document.getElementById('installLine');
    const presetCoreBtn = document.getElementById('installPresetCore');
    const presetAllBtn = document.getElementById('installPresetAll');
    const presetNoneBtn = document.getElementById('installPresetNone');

    if (!selector || !cmdEl || !copyBtn || !summaryEl || !installLine)
        return;

    const checkboxes = Array.from(selector.querySelectorAll('input[name="install-ext"]'));

    const updateInstallCommand = () => {
        const selected = checkboxes.filter(cb => cb.checked).map(cb => cb.value);
        const isExactCore = selected.length === CORE_INSTALL_EXTS.length &&
            CORE_INSTALL_EXTS.every(slug => selected.includes(slug));
        const isAll = selected.length === ALL_INSTALL_EXTS.length &&
            ALL_INSTALL_EXTS.every(slug => selected.includes(slug));
        const selectedExperimental = EXPERIMENTAL_INSTALL_EXTS.filter(slug => selected.includes(slug));
        const formatExpName = slug => slug.charAt(0).toUpperCase() + slug.slice(1);
        const expListText = selectedExperimental.map(formatExpName).join(' and ');

        if (selected.length === 0) {
            cmdEl.textContent = '# Select at least one extension above to generate an install command';
            copyBtn.setAttribute('data-copy', '');
            copyBtn.disabled = true;
            installLine.classList.add('is-empty');
            summaryEl.textContent = 'No extensions selected. Choose at least one module above.';
            return;
        }

        let makeCmd;
        if (isExactCore)
            makeCmd = 'make install';
        else if (isAll)
            makeCmd = 'make install EXTS=all';
        else if (selected.length === 1)
            makeCmd = `make install EXT=${selected[0]}`;
        else
            makeCmd = `make install EXTS="${selected.join(' ')}"`;

        const fullCmd = `${INSTALL_CLONE_PREFIX}${makeCmd}`;
        cmdEl.textContent = fullCmd;
        copyBtn.setAttribute('data-copy', fullCmd);
        copyBtn.disabled = false;
        installLine.classList.remove('is-empty');

        if (isExactCore) {
            summaryEl.textContent = '6 core extensions selected (default). Experimental extensions are opt-in.';
        } else if (isAll) {
            summaryEl.textContent = `All ${ALL_INSTALL_EXTS.length} extensions selected, including experimental ${expListText}.`;
        } else {
            const noun = selected.length === 1 ? 'extension' : 'extensions';
            const expNote = selectedExperimental.length > 0 ? ` (includes experimental ${expListText})` : '';
            summaryEl.textContent = `${selected.length} ${noun} selected${expNote}.`;
        }
    };

    for (const cb of checkboxes)
        cb.addEventListener('change', updateInstallCommand);

    presetCoreBtn?.addEventListener('click', () => {
        for (const cb of checkboxes)
            cb.checked = CORE_INSTALL_EXTS.includes(cb.value);
        updateInstallCommand();
    });

    presetAllBtn?.addEventListener('click', () => {
        for (const cb of checkboxes)
            cb.checked = true;
        updateInstallCommand();
    });

    presetNoneBtn?.addEventListener('click', () => {
        for (const cb of checkboxes)
            cb.checked = false;
        updateInstallCommand();
    });

    window.addEventListener('pageshow', updateInstallCommand);
    updateInstallCommand();
}
