// Popup UI Controller v3.0 Pro
// Glassmorphism UI, Studio Reverb, Bass Enhancer, A/B Compare, Undo/Redo, Realtime Visualizer & Keyboard Shortcuts

import { STORAGE_KEYS, DEFAULT_SETTINGS, DEFAULT_EFFECTS, AUDIO_CONFIG, AI_GENRE_PROFILES } from '../constant.js';
import { EQ_BANDS, PRESETS, getFlatBands, clonePresetBands } from './modules/presets.js';
import { createKnob, updateKnobValue } from './modules/knob.js';
import { createEffectsPanel } from './modules/effects.js';
import { createVisualizer } from './modules/visualizer.js';
import { SiteSettingsManager, getDomain, createSavedSitesList } from './modules/siteSettings.js';
import { createDspGraph } from './modules/dspGraph.js';
import { createDspStrip } from './modules/dspStrip.js';
import { icon, getVolumeIcon } from './modules/icons.js';

// ===================== STATE =====================
let currentSettings = { ...DEFAULT_SETTINGS, bands: getFlatBands() };

let userPresets = {};
let siteManager = new SiteSettingsManager();
let currentDomain = null;
let currentTabId = null;

// Pro Features State
let isMuted = false;
let preMuteVolume = AUDIO_CONFIG.DEFAULT_VOLUME;
let abCompareActive = false;
let viewMode = 'knobs';
let selectedDspBand = '1k';
const undoStack = [];
const redoStack = [];
const MAX_UNDO_DEPTH = AUDIO_CONFIG.MAX_UNDO_DEPTH;

// ===================== DOM ELEMENTS =====================
let powerToggle, statusIndicator, statusText;
let siteFavicon, siteDomain, saveSiteBtn;
let siteProfileBtn, siteProfileIcon, siteProfileLabel, siteProfileDelBtn;
let volumeSlider, volumeDisplay, volumeIcon, muteToggleBtn, boostToggleBtn, maxVolumeLimitSelect;
let presetSelect, eqKnobsContainer, flatEqBtn;
let visualizerSection, effectsContainer;
let userPresetsList, sitePresetsList;
let savePresetBtn, savePresetModal, presetNameInput;
let saveVolumeCheck, saveEffectsCheck, confirmSaveBtn, cancelSaveBtn;
let exportBtn, importBtn, importFileInput;
let settingsBtn, settingsModal, closeSettingsBtn;
let abCompareBtn, undoBtn, redoBtn, toastContainer, presetSearchInput;
let dspGraphSection, dspStripSection, viewModeKnobsBtn, viewModeGraphBtn;
let aiAutoEqBar, aiGenreBadge, aiGenreName, aiAutoEqToggle, aiPresetOptgroup, aiPresetOption, customPresetOption;

// Components
let eqKnobs = {};
let visualizer = null;
let effectsPanel = null;
let dspGraph = null;
let dspStrip = null;
let visualizerInterval = null;

// ===================== INITIALIZATION =====================
async function init() {
    getDOMElements();
    await getCurrentTabInfo();
    await loadSettings();
    await loadUserPresets();
    await siteManager.load();
    await applySiteSettings();
    await checkStatus();

    generateEQKnobs();
    generateDspComponents();
    generateVisualizer();
    generateEffectsPanel();
    generateUserPresetsList();
    generateSitePresetsList();
    updateSiteProfileUI();
    setupEventListeners();
    setupKeyboardShortcuts();
    updateUI();

    // Restore AI Auto-EQ state & query live status from offscreen
    chrome.storage.local.get([STORAGE_KEYS.AI_AUTO_EQ, STORAGE_KEYS.AI_CURRENT_GENRE], (res) => {
        const aiEnabled = !!res[STORAGE_KEYS.AI_AUTO_EQ];
        if (aiAutoEqToggle) {
            aiAutoEqToggle.checked = aiEnabled;
            aiAutoEqToggle.disabled = !currentSettings.enabled;
        }

        if (!currentSettings.enabled) {
            // Audio is currently OFF: AI Auto-EQ must display as OFF!
            updateAiAutoEqBar(false, true);
            if (aiPresetOptgroup) aiPresetOptgroup.style.display = 'none';
            if (currentSettings.preset === 'ai-active') {
                currentSettings.preset = 'flat';
                presetSelect.value = 'flat';
                currentSettings.bands = getFlatBands();
                updateEQKnobs();
                dspGraph?.updateBands(currentSettings.bands);
            }
            return;
        }

        if (!aiEnabled) {
            updateAiAutoEqBar(false, false);
            if (aiPresetOptgroup) aiPresetOptgroup.style.display = 'none';
            return;
        }

        // If a genre is already saved, apply and display it immediately!
        const savedGenre = res[STORAGE_KEYS.AI_CURRENT_GENRE];
        if (savedGenre && AI_GENRE_PROFILES[savedGenre]) {
            const p = AI_GENRE_PROFILES[savedGenre];
            applyAiGenreToUI(p, 0.9, true, { syncAudio: false });
        } else {
            updateAiAutoEqBar(true, false);
        }

        chrome.runtime.sendMessage({ type: 'GET_STATUS' }, (status) => {
            if (!status?.isActive) return;
            const capturedTabId = status.tabId;
            chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
                const activeTab = tabs && tabs[0];
                // Only forward tab title if the active tab IS the one currently being captured!
                if (activeTab && capturedTabId && activeTab.id === capturedTabId && activeTab.title) {
                    chrome.runtime.sendMessage({
                        type: 'UPDATE_TAB_TITLE',
                        target: 'offscreen',
                        title: activeTab.title
                    }).catch(() => {});
                }

                // Query AI status from offscreen
                let attempts = 0;
                function queryAiStatus() {
                    if (!currentSettings.enabled || !aiAutoEqToggle?.checked) return;
                    chrome.runtime.sendMessage({ type: 'GET_AI_STATUS' }, (statusRes) => {
                        if (chrome.runtime.lastError) return;
                        if (!currentSettings.enabled || !aiAutoEqToggle?.checked) return;
                        if (statusRes && statusRes.profile) {
                            applyAiGenreToUI(
                                statusRes.profile,
                                statusRes.confidence ?? 0.9,
                                statusRes.metaMatched,
                                { syncAudio: false }
                            );
                        } else if (attempts < 5) {
                            attempts++;
                            setTimeout(queryAiStatus, 350);
                        }
                    });
                }
                queryAiStatus();
            });
        });
    });
}

function getDOMElements() {
    powerToggle = document.getElementById('powerToggle');
    statusIndicator = document.getElementById('statusIndicator');
    statusText = document.getElementById('statusText');
    siteFavicon = document.getElementById('siteFavicon');
    siteDomain = document.getElementById('siteDomain');
    saveSiteBtn = document.getElementById('saveSiteBtn');
    siteProfileBtn = document.getElementById('siteProfileBtn');
    siteProfileIcon = document.getElementById('siteProfileIcon');
    siteProfileLabel = document.getElementById('siteProfileLabel');
    siteProfileDelBtn = document.getElementById('siteProfileDelBtn');
    volumeSlider = document.getElementById('volumeSlider');
    volumeDisplay = document.getElementById('volumeDisplay');
    volumeIcon = document.getElementById('volumeIcon');
    muteToggleBtn = document.getElementById('muteToggleBtn');
    boostToggleBtn = document.getElementById('boostToggleBtn');
    maxVolumeLimitSelect = document.getElementById('maxVolumeLimit');
    presetSelect = document.getElementById('presetSelect');
    eqKnobsContainer = document.getElementById('eqKnobs');
    flatEqBtn = document.getElementById('flatEqBtn');
    visualizerSection = document.getElementById('visualizerSection');
    effectsContainer = document.getElementById('effectsContainer');
    userPresetsList = document.getElementById('userPresetsList');
    sitePresetsList = document.getElementById('sitePresetsList');
    savePresetBtn = document.getElementById('savePresetBtn');
    savePresetModal = document.getElementById('savePresetModal');
    presetNameInput = document.getElementById('presetNameInput');
    saveVolumeCheck = document.getElementById('saveVolumeCheck');
    saveEffectsCheck = document.getElementById('saveEffectsCheck');
    confirmSaveBtn = document.getElementById('confirmSaveBtn');
    cancelSaveBtn = document.getElementById('cancelSaveBtn');
    exportBtn = document.getElementById('exportBtn');
    importBtn = document.getElementById('importBtn');
    importFileInput = document.getElementById('importFileInput');
    settingsBtn = document.getElementById('settingsBtn');
    settingsModal = document.getElementById('settingsModal');
    closeSettingsBtn = document.getElementById('closeSettingsBtn');
    abCompareBtn = document.getElementById('abCompareBtn');
    undoBtn = document.getElementById('undoBtn');
    redoBtn = document.getElementById('redoBtn');
    toastContainer = document.getElementById('toastContainer');
    presetSearchInput = document.getElementById('presetSearchInput');
    dspGraphSection = document.getElementById('dspGraphSection');
    dspStripSection = document.getElementById('dspStripSection');
    viewModeKnobsBtn = document.getElementById('viewModeKnobsBtn');
    viewModeGraphBtn = document.getElementById('viewModeGraphBtn');
    aiAutoEqBar = document.getElementById('aiAutoEqBar');
    aiGenreBadge = document.getElementById('aiGenreBadge');
    aiGenreName = document.getElementById('aiGenreName');
    aiAutoEqToggle = document.getElementById('aiAutoEqToggle');
    aiPresetOptgroup = document.getElementById('aiPresetOptgroup');
    aiPresetOption = document.getElementById('aiPresetOption');
    customPresetOption = document.getElementById('customPresetOption');
}

async function getCurrentTabInfo() {
    return new Promise((resolve) => {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (tabs && tabs[0]) {
                currentTabId = tabs[0].id;
                currentDomain = getDomain(tabs[0].url);
                if (currentDomain) {
                    siteDomain.textContent = currentDomain;
                    siteFavicon.src = `https://www.google.com/s2/favicons?domain=${currentDomain}&sz=32`;
                    siteFavicon.style.display = 'block';
                    siteFavicon.onerror = () => { siteFavicon.style.display = 'none'; };
                }
            }
            resolve();
        });
    });
}

// ===================== TOAST NOTIFICATIONS (DISABLED) =====================
function showToast(message, type = 'info', duration = 2200) {
    // Completely disabled per user request
    return;
}

// ===================== UNDO / REDO HISTORY =====================
function pushHistory() {
    undoStack.push({
        bands: { ...currentSettings.bands },
        preset: currentSettings.preset
    });
    if (undoStack.length > MAX_UNDO_DEPTH) {
        undoStack.shift();
    }
    // Clear redo when a new action is performed
    redoStack.length = 0;
    updateUndoRedoButtons();
}

function handleUndo() {
    if (undoStack.length === 0) return;
    const currentState = {
        bands: { ...currentSettings.bands },
        preset: currentSettings.preset
    };
    redoStack.push(currentState);

    const prev = undoStack.pop();
    currentSettings.bands = { ...prev.bands };
    currentSettings.preset = prev.preset;
    presetSelect.value = PRESETS[prev.preset] ? prev.preset : 'custom';

    updateEQKnobs();
    dspGraph?.updateBands(currentSettings.bands);
    saveSettings();
    sendSettingsUpdate();
    updateUndoRedoButtons();
}

function handleRedo() {
    if (redoStack.length === 0) return;
    const currentState = {
        bands: { ...currentSettings.bands },
        preset: currentSettings.preset
    };
    undoStack.push(currentState);

    const next = redoStack.pop();
    currentSettings.bands = { ...next.bands };
    currentSettings.preset = next.preset;
    presetSelect.value = PRESETS[next.preset] ? next.preset : 'custom';

    updateEQKnobs();
    dspGraph?.updateBands(currentSettings.bands);
    saveSettings();
    sendSettingsUpdate();
    updateUndoRedoButtons();
}

function updateUndoRedoButtons() {
    if (undoBtn) undoBtn.disabled = undoStack.length === 0;
    if (redoBtn) redoBtn.disabled = redoStack.length === 0;
}

// ===================== UI GENERATION =====================
function generateEQKnobs() {
    eqKnobsContainer.innerHTML = '';
    const range = currentSettings.range || 12;
    EQ_BANDS.forEach(band => {
        const value = currentSettings.bands[band.key] || 0;
        const knob = createKnob({
            id: `eq-${band.key}`,
            label: band.label,
            min: -range,
            max: range,
            value: value,
            size: 32,
            desc: band.desc,
            onChange: (val) => handleEQChange(band.key, val)
        });
        eqKnobs[band.key] = knob;
        eqKnobsContainer.appendChild(knob);
    });
}

function generateDspComponents() {
    if (!dspGraphSection || !dspStripSection) return;

    // Create DSP Graph
    dspGraph = createDspGraph({
        width: 446,
        bands: currentSettings.bands,
        bandParams: currentSettings.bandParams || {},
        maxDb: currentSettings.range || 12,
        selectedBand: selectedDspBand,
        onBandChange: (key, db) => {
            pushHistory();
            currentSettings.bands[key] = db;
            currentSettings.preset = 'custom';
            presetSelect.value = 'custom';
            // Sync rotary knob
            const knob = eqKnobs[key];
            if (knob) {
                const range = currentSettings.range || 12;
                updateKnobValue(knob, db, -range, range);
            }
            saveSettings();
            sendSettingsUpdate();
        },
        onSelectBand: (key) => {
            selectedDspBand = key;
            const bandObj = EQ_BANDS.find(b => b.key === key);
            const label = bandObj ? bandObj.label : key;
            const params = (currentSettings.bandParams && currentSettings.bandParams[key]) || {};
            dspStrip?.selectBand(key, label, params);
        }
    });
    dspGraphSection.innerHTML = '';
    dspGraphSection.appendChild(dspGraph);

    // Create DSP Channel Strip & Parametric Inspector
    dspStrip = createDspStrip({
        pan: currentSettings.pan || 0,
        mono: currentSettings.mono || false,
        preamp: currentSettings.preamp || 0,
        range: currentSettings.range || 12,
        selectedBand: selectedDspBand,
        bandInfo: EQ_BANDS.find(b => b.key === selectedDspBand) || {},
        onPanChange: (newPan) => {
            currentSettings.pan = newPan;
            saveSettings();
            sendSettingsUpdate();
        },
        onMonoToggle: (isMono) => {
            currentSettings.mono = isMono;
            saveSettings();
            sendSettingsUpdate();
        },
        onPreampChange: (newPreamp) => {
            currentSettings.preamp = newPreamp;
            saveSettings();
            sendSettingsUpdate();
        },
        onRangeChange: (newRange) => {
            currentSettings.range = newRange;
            dspGraph?.setMaxDb(newRange);
            updateEQKnobs();
            saveSettings();
        },
        onBandParamChange: (key, updatedParam) => {
            if (!currentSettings.bandParams) currentSettings.bandParams = {};
            currentSettings.bandParams[key] = {
                ...(currentSettings.bandParams[key] || {}),
                ...updatedParam
            };
            dspGraph?.updateParams(currentSettings.bandParams);
            saveSettings();
            sendSettingsUpdate();
        }
    });
    dspStripSection.innerHTML = '';
    dspStripSection.appendChild(dspStrip);
}

function generateVisualizer() {
    visualizer = createVisualizer({
        width: 446,
        height: 52,
        mode: 'bars',
        barCount: 30
    });
    visualizerSection.appendChild(visualizer);

    if (currentSettings.enabled) {
        startVisualizerUpdates();
    }
}

function generateEffectsPanel() {
    effectsPanel = createEffectsPanel(currentSettings.effects, handleEffectsChange);
    effectsContainer.appendChild(effectsPanel);
}

function generateUserPresetsList(filterText = '') {
    userPresetsList.innerHTML = '';
    let presets = Object.entries(userPresets);

    if (filterText) {
        const query = filterText.toLowerCase();
        presets = presets.filter(([_, p]) => p.name.toLowerCase().includes(query));
    }

    if (presets.length === 0) {
        userPresetsList.innerHTML = `
            <div class="no-presets">
                <span class="empty-icon">${icon('inbox', 26)}</span>
                <p>${filterText ? 'Không tìm thấy preset phù hợp.' : 'Chưa có preset. Nhấn + để lưu profile của bạn.'}</p>
            </div>
        `;
        return;
    }

    presets.forEach(([key, preset]) => {
        const item = document.createElement('div');
        item.className = 'preset-item';
        item.innerHTML = `
            <div class="preset-item-info">
                <span class="preset-item-star">${icon('star', 12)}</span>
                <span class="preset-item-name">${preset.name}</span>
            </div>
            <button class="preset-item-delete" data-key="${key}" title="Xóa preset này">${icon('trash-2', 12)}</button>
        `;
        item.addEventListener('click', (e) => {
            if (!e.target.classList.contains('preset-item-delete')) {
                applyUserPreset(key);
            }
        });
        item.querySelector('.preset-item-delete').addEventListener('click', (e) => {
            e.stopPropagation();
            deleteUserPreset(key);
        });
        userPresetsList.appendChild(item);
    });
}

function generateSitePresetsList() {
    const list = createSavedSitesList(
        siteManager,
        (domain) => {
            const settings = siteManager.getForSite(domain);
            if (settings) {
                applySettings(settings);
            }
        },
        async (domain) => {
            await siteManager.removeForSite(domain);
            generateSitePresetsList();
            showToast(`Đã xóa cài đặt cho ${domain}`, 'info');
        }
    );
    sitePresetsList.innerHTML = '';
    sitePresetsList.appendChild(list);
}

// ===================== EVENT LISTENERS =====================
function setupEventListeners() {
    // Power toggle
    powerToggle.addEventListener('change', handlePowerToggle);

    // Tabs
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.tab-content').forEach(c => {
                c.classList.remove('active');
                c.classList.remove('tab-entering');
            });
            btn.classList.add('active');
            const target = document.getElementById(`tab-${btn.dataset.tab}`);
            target.classList.add('active');
            target.classList.add('tab-entering');
        });
    });

    // Volume slider & Mute
    volumeSlider.addEventListener('input', handleVolumeSlider);
    if (muteToggleBtn) {
        muteToggleBtn.addEventListener('click', toggleMute);
    }
    if (boostToggleBtn) {
        boostToggleBtn.addEventListener('click', toggleBoost);
    }
    if (maxVolumeLimitSelect) {
        maxVolumeLimitSelect.addEventListener('change', handleMaxVolumeLimitChange);
    }

    // Volume quick marks
    document.querySelectorAll('.volume-mark').forEach(mark => {
        mark.addEventListener('click', () => {
            const value = parseInt(mark.dataset.value);
            volumeSlider.value = value;
            handleVolumeSlider();
        });
    });

    // Preset select
    presetSelect.addEventListener('change', handlePresetChange);

    // Flat EQ
    flatEqBtn.addEventListener('click', handleFlatEQ);

    // Save site profile & Toggle site custom profile
    if (saveSiteBtn) saveSiteBtn.addEventListener('click', handleSaveSite);

    if (siteProfileBtn) {
        siteProfileBtn.addEventListener('click', async () => {
            if (!currentDomain) return;
            const hasCustom = siteManager.hasSiteSettings(currentDomain);
            if (!hasCustom) {
                await siteManager.saveForSite(currentDomain, currentSettings);
                updateSiteProfileUI();
                generateSitePresetsList();
                showToast(`Đã tạo cấu hình riêng cho ${currentDomain}`, 'success');
            } else {
                await siteManager.saveForSite(currentDomain, currentSettings);
                generateSitePresetsList();
                showToast(`Đã cập nhật cấu hình cho ${currentDomain}`, 'success');
            }
        });
    }

    if (siteProfileDelBtn) {
        siteProfileDelBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (!currentDomain) return;
            await siteManager.removeForSite(currentDomain);
            await loadSettings();
            updateEQKnobs();
            dspGraph?.updateBands(currentSettings.bands);
            if (effectsPanel) effectsPanel.setEffects(currentSettings.effects);
            volumeSlider.value = currentSettings.volume;
            handleVolumeSlider();
            updateSiteProfileUI();
            generateSitePresetsList();
            sendSettingsUpdate();
            showToast(`Đã xóa cấu hình riêng của ${currentDomain}, dùng cấu hình chung`, 'info');
        });
    }

    // A/B Compare Toggle
    if (abCompareBtn) {
        abCompareBtn.addEventListener('click', toggleABCompare);
    }

    // Undo / Redo
    if (undoBtn) undoBtn.addEventListener('click', handleUndo);
    if (redoBtn) redoBtn.addEventListener('click', handleRedo);

    // Preset Search
    if (presetSearchInput) {
        presetSearchInput.addEventListener('input', (e) => {
            generateUserPresetsList(e.target.value.trim());
        });
    }

    // Preset Modal
    savePresetBtn.addEventListener('click', () => {
        presetNameInput.value = '';
        savePresetModal.style.display = 'flex';
        presetNameInput.focus();
    });
    confirmSaveBtn.addEventListener('click', handleSavePreset);
    cancelSaveBtn.addEventListener('click', () => savePresetModal.style.display = 'none');
    savePresetModal.addEventListener('click', (e) => {
        if (e.target === savePresetModal) savePresetModal.style.display = 'none';
    });
    presetNameInput.addEventListener('keyup', (e) => {
        if (e.key === 'Enter') handleSavePreset();
    });

    // Export/Import
    exportBtn.addEventListener('click', handleExport);
    importBtn.addEventListener('click', () => importFileInput.click());
    importFileInput.addEventListener('change', handleImport);

    // Settings Modal
    settingsBtn.addEventListener('click', () => settingsModal.style.display = 'flex');
    closeSettingsBtn.addEventListener('click', () => settingsModal.style.display = 'none');
    settingsModal.addEventListener('click', (e) => {
        if (e.target === settingsModal) settingsModal.style.display = 'none';
    });

    // View mode toggle (Knobs vs Curve DSP)
    if (viewModeKnobsBtn && viewModeGraphBtn) {
        viewModeKnobsBtn.addEventListener('click', () => setViewMode('knobs'));
        viewModeGraphBtn.addEventListener('click', () => setViewMode('graph'));
    }

    // AI Auto-Genre EQ Toggle
    if (aiAutoEqToggle) {
        aiAutoEqToggle.addEventListener('change', () => {
            const enabled = aiAutoEqToggle.checked;
            chrome.storage.local.set({ [STORAGE_KEYS.AI_AUTO_EQ]: enabled });

            if (!currentSettings.enabled) {
                updateAiAutoEqBar(false, true);
                showToast(enabled ? 'Auto AI sẽ tự kích hoạt khi Bật Audio' : 'Đã tắt Auto AI', 'info');
                return;
            }

            updateAiAutoEqBar(enabled, false);

            if (enabled) {
                // Pass current tab title directly so offscreen classifier starts & detects cleanly
                chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
                    const activeTab = tabs && tabs[0];
                    const tabTitle = activeTab?.title || '';
                    chrome.runtime.sendMessage({
                        type: 'SET_AI_AUTO_EQ',
                        target: 'offscreen',
                        enabled: true,
                        title: tabTitle
                    }, () => {
                        if (chrome.runtime.lastError) return;
                        if (!aiAutoEqToggle.checked) return;
                        setTimeout(() => {
                            if (!aiAutoEqToggle.checked) return;
                            chrome.runtime.sendMessage({ type: 'GET_AI_STATUS', title: tabTitle }, (statusRes) => {
                                if (chrome.runtime.lastError) return;
                                if (statusRes && statusRes.profile && aiAutoEqToggle.checked) {
                                    applyAiGenreToUI(
                                        statusRes.profile,
                                        statusRes.confidence ?? 0.9,
                                        statusRes.metaMatched ?? false,
                                        { syncAudio: false }
                                    );
                                }
                            });
                        }, 300);
                    });
                });
            } else {
                chrome.storage.local.remove([STORAGE_KEYS.AI_CURRENT_GENRE]);
                chrome.runtime.sendMessage({
                    type: 'SET_AI_AUTO_EQ',
                    target: 'offscreen',
                    enabled: false
                }, () => { if (chrome.runtime.lastError) {} });

                if (aiPresetOptgroup) aiPresetOptgroup.style.display = 'none';

                // Instantly revert to flat curve or site profile so turning OFF is audibly and visibly clear!
                const domain = currentDomain;
                const hasSite = domain && siteManager.hasSiteSettings(domain);
                const siteConf = hasSite ? siteManager.getForSite(domain) : null;

                if (siteConf && siteConf.bands) {
                    currentSettings.bands = { ...siteConf.bands };
                    currentSettings.preset = siteConf.preset || 'flat';
                } else {
                    currentSettings.bands = getFlatBands();
                    currentSettings.preset = 'flat';
                }

                presetSelect.value = PRESETS[currentSettings.preset] ? currentSettings.preset : 'flat';
                updateEQKnobs();
                dspGraph?.updateBands(currentSettings.bands);
                saveSettings();
                sendSettingsUpdate();
                showToast('Đã tắt Auto AI', 'info');
            }
        });
    }

    // Background messages
    chrome.runtime.onMessage.addListener(handleBackgroundMessage);
}

function setViewMode(mode) {
    viewMode = mode;
    if (mode === 'knobs') {
        viewModeKnobsBtn?.classList.add('active');
        viewModeGraphBtn?.classList.remove('active');
        if (eqKnobsContainer) eqKnobsContainer.style.display = 'flex';
        if (dspGraphSection) dspGraphSection.style.display = 'none';
    } else {
        viewModeKnobsBtn?.classList.remove('active');
        viewModeGraphBtn?.classList.add('active');
        if (eqKnobsContainer) eqKnobsContainer.style.display = 'none';
        if (dspGraphSection) dspGraphSection.style.display = 'block';
        dspGraph?.updateBands(currentSettings.bands);
    }
}

// ===================== KEYBOARD SHORTCUTS =====================
function setupKeyboardShortcuts() {
    window.addEventListener('keydown', (e) => {
        // Ignore typing in input fields
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') {
            return;
        }

        // Ctrl+Z = Undo
        if (e.ctrlKey && e.key.toLowerCase() === 'z' && !e.shiftKey) {
            e.preventDefault();
            handleUndo();
            return;
        }

        // Ctrl+Y or Ctrl+Shift+Z = Redo
        if ((e.ctrlKey && e.key.toLowerCase() === 'y') || (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'z')) {
            e.preventDefault();
            handleRedo();
            return;
        }

        switch (e.key) {
            case ' ':
                e.preventDefault();
                powerToggle.checked = !powerToggle.checked;
                handlePowerToggle();
                break;

            case 'ArrowUp':
                e.preventDefault();
                changeVolumeBy(5);
                break;

            case 'ArrowDown':
                e.preventDefault();
                changeVolumeBy(-5);
                break;

            case 'm':
            case 'M':
                e.preventDefault();
                toggleMute();
                break;

            case 'a':
            case 'A':
                e.preventDefault();
                toggleABCompare();
                break;

            case 'r':
            case 'R':
                e.preventDefault();
                handleFlatEQ();
                break;
        }
    });
}

function changeVolumeBy(delta) {
    let newVal = (currentSettings.volume !== undefined ? currentSettings.volume : 100) + delta;
    newVal = Math.max(0, Math.min(100, newVal));
    volumeSlider.value = newVal;
    handleVolumeSlider();
}

function toggleMute() {
    if (!isMuted) {
        preMuteVolume = currentSettings.volume || 100;
        volumeSlider.value = 0;
        isMuted = true;
    } else {
        volumeSlider.value = Math.min(100, preMuteVolume || 100);
        isMuted = false;
    }
    handleVolumeSlider();
}

function toggleBoost() {
    currentSettings.boostEnabled = !currentSettings.boostEnabled;
    updateBoostUI();
    saveSettings();
    sendSettingsUpdate();
    const mult = currentSettings.boostMultiplier || 2.0;
    const label = mult === 4.0 ? '+12dB (4x)' : '+6dB (2x)';
    const msg = currentSettings.boostEnabled 
        ? `Đã bật Khuyếch đại âm lượng (${label})` 
        : `Đã tắt Khuyếch đại âm lượng`;
    showToast(msg, currentSettings.boostEnabled ? 'success' : 'info');
}

function updateBoostUI() {
    if (!boostToggleBtn) return;
    const isBoost = !!currentSettings.boostEnabled;
    boostToggleBtn.classList.toggle('active', isBoost);
    const mult = currentSettings.boostMultiplier || 2.0;
    const label = mult === 4.0 ? '+12dB' : '+6dB';
    boostToggleBtn.innerHTML = isBoost
        ? `${icon('zap', 11, 'boost-icon')}<span class="boost-label">Boost ${label}</span>`
        : `${icon('zap', 11, 'boost-icon')}<span class="boost-label">Boost</span>`;
}

function handleMaxVolumeLimitChange() {
    if (!maxVolumeLimitSelect) return;
    const val = parseInt(maxVolumeLimitSelect.value);
    if (val === 100) {
        currentSettings.boostEnabled = false;
        currentSettings.boostMultiplier = 1.0;
    } else if (val === 400) {
        currentSettings.boostMultiplier = 4.0;
        currentSettings.boostEnabled = true;
    } else {
        currentSettings.boostMultiplier = 2.0;
        currentSettings.boostEnabled = true;
    }
    updateBoostUI();
    saveSettings();
    sendSettingsUpdate();
}

// ===================== A/B COMPARE =====================
function toggleABCompare() {
    if (!currentSettings.enabled) {
        showToast('Vui lòng bật Audio trước khi so sánh A/B', 'warning');
        return;
    }

    chrome.runtime.sendMessage({ type: 'TOGGLE_AB_COMPARE' }, (response) => {
        if (chrome.runtime.lastError) return;
        if (response && response.success) {
            abCompareActive = response.abActive;
            if (abCompareBtn) {
                abCompareBtn.classList.toggle('active', abCompareActive);
                const txt = abCompareBtn.querySelector('.ab-text');
                if (txt) txt.textContent = abCompareActive ? 'Bypass' : 'Normal';
            }
        }
    });
}

// ===================== HANDLERS =====================
async function handlePowerToggle() {
    const wantEnabled = powerToggle.checked;
    powerToggle.disabled = true;

    if (wantEnabled) {
        updateStatus(false);
        statusText.textContent = 'Khởi động...';

        chrome.runtime.sendMessage({ type: 'START_AUDIO_CAPTURE' }, async (response) => {
            if (chrome.runtime.lastError) {
                console.warn('[Audio EQ] START_AUDIO_CAPTURE error:', chrome.runtime.lastError.message);
            }
            powerToggle.disabled = false;
            if (response && response.success) {
                currentSettings.enabled = true;
                powerToggle.checked = true;
                updateStatus(true);
                await saveSettings();
                await sendSettingsUpdate();
                startVisualizerUpdates();
            } else {
                powerToggle.checked = false;
                currentSettings.enabled = false;
                updateStatus(false);
                statusText.textContent = 'Off';
                await saveSettings();
                showToast('Không thể kích hoạt tab capture: ' + (response?.error || 'Vui lòng thử lại'), 'error');
            }
        });
    } else {
        chrome.runtime.sendMessage({ type: 'STOP_AUDIO_CAPTURE' }, async () => {
            if (chrome.runtime.lastError) {}
            powerToggle.disabled = false;
            currentSettings.enabled = false;
            powerToggle.checked = false;
            updateStatus(false);
            stopVisualizerUpdates();
            await saveSettings();
        });
    }
}

function handleVolumeSlider() {
    const value = Math.max(0, Math.min(100, parseInt(volumeSlider.value) || 0));
    currentSettings.volume = value;

    // Update display & Mute state
    volumeDisplay.textContent = `${value}%`;
    isMuted = value === 0;
    if (volumeIcon) {
        volumeIcon.innerHTML = getVolumeIcon(value, isMuted);
    }

    // Update dynamic track gradient (0-100%)
    volumeSlider.style.setProperty('--volume-percent', `${value}%`);

    // Dynamic color styling: Zyno Cyber Cyan palette
    if (value === 0) {
        volumeDisplay.style.background = 'linear-gradient(135deg, #64748b, #94a3b8)';
    } else {
        volumeDisplay.style.background = 'linear-gradient(135deg, #00f0dc 0%, #0090f0 100%)';
    }
    volumeDisplay.style.webkitBackgroundClip = 'text';

    // Update marks: mathematically matches 0, 25, 50, 75, 100
    document.querySelectorAll('.volume-mark').forEach(mark => {
        const markValue = parseInt(mark.dataset.value);
        mark.classList.toggle('active', markValue === value);
    });

    saveSettings();
    sendSettingsUpdate();
}

async function handleEQChange(band, value) {
    pushHistory();
    currentSettings.bands[band] = value;
    currentSettings.preset = 'custom';
    if (customPresetOption) customPresetOption.style.display = 'block';
    if (aiPresetOptgroup) aiPresetOptgroup.style.display = 'none';
    presetSelect.value = 'custom';
    if (aiAutoEqToggle && aiAutoEqToggle.checked) {
        aiAutoEqToggle.checked = false;
        chrome.storage.local.set({ [STORAGE_KEYS.AI_AUTO_EQ]: false });
        chrome.storage.local.remove([STORAGE_KEYS.AI_CURRENT_GENRE]);
        chrome.runtime.sendMessage({
            type: 'SET_AI_AUTO_EQ',
            target: 'offscreen',
            enabled: false
        }, () => { if (chrome.runtime.lastError) {} });
        updateAiAutoEqBar(false, !currentSettings.enabled);
    }
    dspGraph?.updateBands(currentSettings.bands);
    await saveSettings();
    await sendSettingsUpdate();
}

async function handlePresetChange() {
    const preset = presetSelect.value;
    if (preset === 'custom' || preset === 'ai-active') return;

    if (aiAutoEqToggle && aiAutoEqToggle.checked) {
        aiAutoEqToggle.checked = false;
        chrome.storage.local.set({ [STORAGE_KEYS.AI_AUTO_EQ]: false });
        chrome.storage.local.remove([STORAGE_KEYS.AI_CURRENT_GENRE]);
        chrome.runtime.sendMessage({
            type: 'SET_AI_AUTO_EQ',
            target: 'offscreen',
            enabled: false
        }, () => { if (chrome.runtime.lastError) {} });
        updateAiAutoEqBar(false, !currentSettings.enabled);
    }

    if (aiPresetOptgroup) aiPresetOptgroup.style.display = 'none';

    if (PRESETS[preset]) {
        pushHistory();
        currentSettings.preset = preset;
        currentSettings.bands = clonePresetBands(preset);
        updateEQKnobs();
        dspGraph?.updateBands(currentSettings.bands);
        await saveSettings();
        await sendSettingsUpdate();
    }
}

async function handleFlatEQ() {
    pushHistory();
    if (aiAutoEqToggle && aiAutoEqToggle.checked) {
        aiAutoEqToggle.checked = false;
        chrome.storage.local.set({ [STORAGE_KEYS.AI_AUTO_EQ]: false });
        chrome.storage.local.remove([STORAGE_KEYS.AI_CURRENT_GENRE]);
        chrome.runtime.sendMessage({
            type: 'SET_AI_AUTO_EQ',
            target: 'offscreen',
            enabled: false
        }, () => { if (chrome.runtime.lastError) {} });
        updateAiAutoEqBar(false, !currentSettings.enabled);
    }
    if (aiPresetOptgroup) aiPresetOptgroup.style.display = 'none';
    currentSettings.preset = 'flat';
    currentSettings.bands = getFlatBands();
    presetSelect.value = 'flat';
    updateEQKnobs();
    dspGraph?.updateBands(currentSettings.bands);
    await saveSettings();
    await sendSettingsUpdate();
}

async function handleEffectsChange(effects) {
    currentSettings.effects = { ...effects };
    await saveSettings();
    await sendEffectsUpdate();
}

async function handleSaveSite() {
    if (!currentDomain) return;
    await siteManager.saveForSite(currentDomain, currentSettings);
    generateSitePresetsList();
    if (saveSiteBtn) saveSiteBtn.innerHTML = icon('check', 13);
    showToast(`Đã lưu cấu hình cho ${currentDomain}`, 'success');
    if (saveSiteBtn) {
        setTimeout(() => { saveSiteBtn.innerHTML = icon('save', 13); }, 1800);
    }
    updateSiteProfileUI();
}

async function handleSavePreset() {
    const name = presetNameInput.value.trim();
    if (!name) {
        showToast('Vui lòng nhập tên preset', 'warning');
        return;
    }

    const key = Date.now().toString();
    userPresets[key] = {
        name: name,
        bands: { ...currentSettings.bands },
        volume: saveVolumeCheck.checked ? currentSettings.volume : undefined,
        effects: saveEffectsCheck.checked ? { ...currentSettings.effects } : undefined,
        preamp: currentSettings.preamp,
        pan: currentSettings.pan,
        mono: currentSettings.mono,
        range: currentSettings.range,
        bandParams: currentSettings.bandParams ? { ...currentSettings.bandParams } : undefined,
        savedAt: Date.now()
    };

    await saveUserPresets();
    generateUserPresetsList();
    savePresetModal.style.display = 'none';
    showToast(`Đã lưu preset "${name}" thành công!`, 'success');
}

async function applyUserPreset(key) {
    const preset = userPresets[key];
    if (!preset) return;

    pushHistory();
    currentSettings.bands = { ...preset.bands };
    if (preset.volume !== undefined) {
        currentSettings.volume = preset.volume;
        volumeSlider.value = preset.volume;
        handleVolumeSlider();
    }
    if (preset.preamp !== undefined) currentSettings.preamp = preset.preamp;
    if (preset.pan !== undefined) currentSettings.pan = preset.pan;
    if (preset.mono !== undefined) currentSettings.mono = preset.mono;
    if (preset.range !== undefined) {
        currentSettings.range = preset.range;
        dspGraph?.setMaxDb(preset.range);
    }
    if (preset.bandParams) {
        currentSettings.bandParams = { ...preset.bandParams };
        dspGraph?.updateParams(preset.bandParams);
    }
    dspStrip?.setMasterValues({
        pan: currentSettings.pan,
        preamp: currentSettings.preamp,
        mono: currentSettings.mono,
        range: currentSettings.range
    });
    if (preset.effects) {
        currentSettings.effects = { ...preset.effects };
        effectsPanel.setEffects(preset.effects);
    }

    currentSettings.preset = `user_${key}`;
    updateEQKnobs();
    dspGraph?.updateBands(currentSettings.bands);
    await saveSettings();
    await sendSettingsUpdate();
}

async function deleteUserPreset(key) {
    const name = userPresets[key]?.name;
    if (!confirm(`Bạn có chắc muốn xóa preset "${name}"?`)) return;
    delete userPresets[key];
    await saveUserPresets();
    generateUserPresetsList(presetSearchInput ? presetSearchInput.value.trim() : '');
    showToast(`Đã xóa preset "${name}"`, 'info');
}

async function applySiteSettings() {
    if (!currentDomain || !siteManager.autoApply) return;
    const siteSettings = siteManager.getForSite(currentDomain);
    if (siteSettings) {
        // If AI Auto-EQ is active, Audio is ON, and a genre was detected, preserve the dynamic AI acoustic curve!
        if (currentSettings.enabled) {
            const aiRes = await new Promise(r => chrome.storage.local.get([STORAGE_KEYS.AI_AUTO_EQ, STORAGE_KEYS.AI_CURRENT_GENRE], r));
            const aiActive = !!aiRes[STORAGE_KEYS.AI_AUTO_EQ];
            const currentGenre = aiRes[STORAGE_KEYS.AI_CURRENT_GENRE];
            if (aiActive && currentGenre && AI_GENRE_PROFILES[currentGenre]) {
                const p = AI_GENRE_PROFILES[currentGenre];
                applySettings({
                    ...siteSettings,
                    bands: { ...p.bands },
                    effects: mergeEffectProfiles(siteSettings.effects, p.effects),
                    preset: 'ai-active'
                });
                applyAiGenreToUI(p, 0.9, true, { syncAudio: false });
                updateSiteProfileUI();
                return;
            }
        }
        applySettings(siteSettings);
    }
    updateSiteProfileUI();
}

function updateSiteProfileUI() {
    if (!siteProfileBtn || !currentDomain) return;
    const hasCustom = siteManager.hasSiteSettings(currentDomain);
    if (hasCustom) {
        siteProfileBtn.classList.add('active');
        if (siteProfileIcon) siteProfileIcon.innerHTML = icon('star', 12);
        if (siteProfileLabel) siteProfileLabel.textContent = `Riêng: ${currentDomain}`;
        siteProfileBtn.title = `Đang áp dụng cấu hình riêng cho ${currentDomain}. Click để cập nhật lại.`;
        if (siteProfileDelBtn) siteProfileDelBtn.style.display = 'inline-flex';
    } else {
        siteProfileBtn.classList.remove('active');
        if (siteProfileIcon) siteProfileIcon.innerHTML = icon('globe', 12);
        if (siteProfileLabel) siteProfileLabel.textContent = 'Chung (Mặc định)';
        siteProfileBtn.title = `Click để tạo cấu hình âm thanh riêng cho ${currentDomain}`;
        if (siteProfileDelBtn) siteProfileDelBtn.style.display = 'none';
    }
}

function applySettings(settings) {
    if (settings.bands) {
        currentSettings.bands = { ...settings.bands };
        updateEQKnobs();
        dspGraph?.updateBands(currentSettings.bands);
    }
    if (settings.volume !== undefined) {
        currentSettings.volume = settings.volume;
        volumeSlider.value = settings.volume;
        handleVolumeSlider();
    }
    if (settings.preamp !== undefined) currentSettings.preamp = settings.preamp;
    if (settings.pan !== undefined) currentSettings.pan = settings.pan;
    if (settings.mono !== undefined) currentSettings.mono = settings.mono;
    if (settings.range !== undefined) {
        currentSettings.range = settings.range;
        dspGraph?.setMaxDb(settings.range);
    }
    if (settings.bandParams) {
        currentSettings.bandParams = { ...settings.bandParams };
        dspGraph?.updateParams(settings.bandParams);
    }
    if (settings.boostEnabled !== undefined) {
        currentSettings.boostEnabled = !!settings.boostEnabled;
        updateBoostUI();
    }
    if (settings.boostMultiplier !== undefined) {
        currentSettings.boostMultiplier = settings.boostMultiplier;
        updateBoostUI();
        if (maxVolumeLimitSelect) {
            maxVolumeLimitSelect.value = settings.boostMultiplier === 4.0 ? '400' : '200';
        }
    }
    dspStrip?.setMasterValues({
        pan: currentSettings.pan,
        preamp: currentSettings.preamp,
        mono: currentSettings.mono,
        range: currentSettings.range
    });
    if (settings.effects) {
        currentSettings.effects = { ...settings.effects };
        effectsPanel?.setEffects(settings.effects);
    }
    if (settings.preset) {
        currentSettings.preset = settings.preset;
        presetSelect.value = PRESETS[settings.preset] ? settings.preset : 'custom';
    }
    saveSettings();
    sendSettingsUpdate();
}

function handleBackgroundMessage(message) {
    switch (message.type) {
        case 'AUDIO_STARTED':
            currentSettings.enabled = true;
            powerToggle.checked = true;
            updateStatus(true);
            startVisualizerUpdates();
            break;
        case 'AUDIO_STOPPED':
            currentSettings.enabled = false;
            powerToggle.checked = false;
            updateStatus(false);
            stopVisualizerUpdates();
            break;
        case 'AUDIO_ERROR':
            currentSettings.enabled = false;
            powerToggle.checked = false;
            updateStatus(false);
            statusText.textContent = 'Off';
            stopVisualizerUpdates();
            showToast('Lỗi xử lý âm thanh: ' + (message.error || ''), 'error');
            break;
        case 'AI_GENRE_DETECTED':
            if (currentSettings.enabled && aiAutoEqToggle?.checked && message.profile) {
                applyAiGenreToUI(message.profile, message.confidence, message.metaMatched, { syncAudio: false });
            }
            break;
    }
}

function mergeEffectProfiles(baseEffects = {}, overrideEffects = {}) {
    return {
        ...DEFAULT_EFFECTS,
        ...baseEffects,
        limiter: { ...DEFAULT_EFFECTS.limiter, ...(baseEffects.limiter || {}), ...(overrideEffects.limiter || {}) },
        spatial: { ...DEFAULT_EFFECTS.spatial, ...(baseEffects.spatial || {}), ...(overrideEffects.spatial || {}) },
        autoPan: { ...DEFAULT_EFFECTS.autoPan, ...(baseEffects.autoPan || {}), ...(overrideEffects.autoPan || {}) },
        reverb: { ...DEFAULT_EFFECTS.reverb, ...(baseEffects.reverb || {}), ...(overrideEffects.reverb || {}) },
        bassEnhancer: { ...DEFAULT_EFFECTS.bassEnhancer, ...(baseEffects.bassEnhancer || {}), ...(overrideEffects.bassEnhancer || {}) }
    };
}

function applyAiGenreToUI(profile, confidence = 0.9, metaMatched = false, { syncAudio = true } = {}) {
    if (!profile) return;
    if (!currentSettings.enabled || !aiAutoEqToggle?.checked) {
        // Master Audio is OFF or Auto AI is OFF: do not display or apply active AI Auto-EQ
        updateAiAutoEqBar(false, !currentSettings.enabled);
        if (aiPresetOptgroup) aiPresetOptgroup.style.display = 'none';
        return;
    }
    updateAiGenreBadge(profile, confidence, metaMatched);

    // Sync Preset dropdown to show AI Active genre instead of Flat/stale preset
    if (aiPresetOptgroup && aiPresetOption) {
        aiPresetOptgroup.style.display = 'block';
        aiPresetOption.textContent = `AI: ${profile.name}`;
        presetSelect.value = 'ai-active';
        currentSettings.preset = 'ai-active';
    }

    if (profile.bands) {
        currentSettings.bands = { ...profile.bands };
        updateEQKnobs();
        dspGraph?.updateBands(currentSettings.bands);
    }
    if (profile.effects) {
        currentSettings.effects = mergeEffectProfiles(currentSettings.effects, profile.effects);
        if (effectsPanel) {
            effectsPanel.setEffects(currentSettings.effects);
        }
    }

    saveSettings();
    if (syncAudio) {
        sendSettingsUpdate();
    }
}

function updateAiAutoEqBar(enabled, isAudioOff = false) {
    if (!aiAutoEqBar || !aiGenreName) return;
    if (isAudioOff || !currentSettings.enabled) {
        aiAutoEqBar.classList.remove('active');
        aiAutoEqBar.classList.add('disabled');
        aiGenreName.textContent = 'AI Auto-EQ: Đã tắt';
        if (aiAutoEqToggle) {
            aiAutoEqToggle.disabled = true;
        }
        return;
    }
    aiAutoEqBar.classList.remove('disabled');
    if (aiAutoEqToggle) {
        aiAutoEqToggle.disabled = false;
    }
    if (enabled) {
        aiAutoEqBar.classList.add('active');
        if (aiGenreName.textContent.includes('Tắt') || aiGenreName.textContent.includes('Đang chờ')) {
            aiGenreName.textContent = 'AI Auto-EQ: Đang nghe & phân tích...';
        }
    } else {
        aiAutoEqBar.classList.remove('active');
        aiGenreName.textContent = 'AI Auto-EQ: Đã tắt';
    }
}

function updateAiGenreBadge(profile, confidence, metaMatched) {
    if (!aiGenreName || !aiAutoEqBar) return;
    const confPct = Math.round((confidence || 0.8) * 100);
    const sourceTag = metaMatched ? 'Hybrid' : 'FFT';
    aiGenreName.innerHTML = `${icon(profile.iconName || 'sparkles', 12)} <span>${profile.name} (${confPct}% ${sourceTag})</span>`;
    aiAutoEqBar.classList.add('active');
}

// ===================== VISUALIZER POLLING =====================
function startVisualizerUpdates() {
    if (visualizerInterval) return;

    visualizerInterval = setInterval(() => {
        chrome.runtime.sendMessage({ type: 'GET_ANALYSER_DATA' }, (response) => {
            if (chrome.runtime.lastError) return;
            if (response && response.success && response.data) {
                visualizer?.updateData(response.data, response.timeData);
            }
        });
    }, 35); // ~28 FPS for smooth, responsive visualization
}

function stopVisualizerUpdates() {
    if (visualizerInterval) {
        clearInterval(visualizerInterval);
        visualizerInterval = null;
    }
    visualizer?.reset();
}

// ===================== IMPORT / EXPORT =====================
function encodeConfig(config) {
    const json = JSON.stringify(config);
    const base64 = btoa(unescape(encodeURIComponent(json)));
    return 'AEQ3:' + base64.split('').map(c => String.fromCharCode(c.charCodeAt(0) + 3)).join('');
}

function decodeConfig(encoded) {
    try {
        if (encoded.startsWith('AEQ3:') || encoded.startsWith('AEQ2:') || encoded.startsWith('AEQ1:')) {
            const base64 = encoded.substring(5).split('').map(c => String.fromCharCode(c.charCodeAt(0) - 3)).join('');
            return JSON.parse(decodeURIComponent(escape(atob(base64))));
        }
        return JSON.parse(encoded);
    } catch (e) {
        throw new Error('Định dạng file không tương thích');
    }
}

function handleExport() {
    const exportData = {
        version: '3.0',
        exportDate: new Date().toISOString(),
        settings: {
            volume: currentSettings.volume,
            preset: currentSettings.preset,
            bands: { ...currentSettings.bands },
            effects: { ...currentSettings.effects },
            preamp: currentSettings.preamp,
            pan: currentSettings.pan,
            mono: currentSettings.mono,
            range: currentSettings.range,
            bandParams: currentSettings.bandParams,
            boostEnabled: !!currentSettings.boostEnabled,
            boostMultiplier: currentSettings.boostMultiplier || 2.0
        },
        userPresets: { ...userPresets },
        siteSettings: siteManager.siteSettings
    };

    const blob = new Blob([encodeConfig(exportData)], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `audio-eq-pro-backup-${new Date().toISOString().slice(0, 10)}.aeq`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('Đã xuất file cấu hình dự phòng (.aeq)', 'success');
}

async function handleImport(event) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = '';

    try {
        const text = await file.text();
        const data = decodeConfig(text);

        if (!data.settings?.bands) throw new Error('Dữ liệu không hợp lệ');

        applySettings(data.settings);

        if (data.userPresets) {
            Object.entries(data.userPresets).forEach(([key, preset]) => {
                userPresets[`imp_${Date.now()}_${key}`] = preset;
            });
            await saveUserPresets();
            generateUserPresetsList();
        }

        if (data.siteSettings) {
            Object.assign(siteManager.siteSettings, data.siteSettings);
            await siteManager.save();
            generateSitePresetsList();
        }

        showToast('Nhập cấu hình thành công!', 'success');
    } catch (error) {
        showToast('Lỗi khi nhập file: ' + error.message, 'error');
    }
}

// ===================== STORAGE =====================
async function loadSettings() {
    return new Promise((resolve) => {
        chrome.storage.local.get([STORAGE_KEYS.SETTINGS, STORAGE_KEYS.MASTER_ENABLED], (result) => {
            const masterEnabled = result[STORAGE_KEYS.MASTER_ENABLED] ?? result[STORAGE_KEYS.SETTINGS]?.enabled ?? false;
            if (result[STORAGE_KEYS.SETTINGS]) {
                currentSettings = {
                    ...currentSettings,
                    ...result[STORAGE_KEYS.SETTINGS],
                    enabled: masterEnabled,
                    effects: mergeEffectProfiles(DEFAULT_EFFECTS, result[STORAGE_KEYS.SETTINGS].effects)
                };
            } else {
                currentSettings.enabled = masterEnabled;
            }
            resolve();
        });
    });
}

async function saveSettings() {
    return new Promise((resolve) => {
        const settingsToSave = {
            volume: currentSettings.volume !== undefined ? Math.min(100, currentSettings.volume) : 100,
            preset: currentSettings.preset,
            bands: { ...currentSettings.bands },
            effects: { ...currentSettings.effects },
            preamp: currentSettings.preamp || 0,
            pan: currentSettings.pan || 0,
            mono: !!currentSettings.mono,
            range: currentSettings.range || AUDIO_CONFIG.DEFAULT_RANGE_DB,
            bandParams: currentSettings.bandParams || {},
            enabled: currentSettings.enabled,
            boostEnabled: !!currentSettings.boostEnabled,
            boostMultiplier: currentSettings.boostMultiplier || 2.0
        };

        // If currently on a domain with custom settings saved, sync updates directly to this site's profile
        // but avoid overwriting static site profile when AI dynamic EQ is active
        if (currentDomain && siteManager.hasSiteSettings(currentDomain) && currentSettings.preset !== 'ai-active') {
            siteManager.saveForSite(currentDomain, currentSettings).then(() => {
                updateSiteProfileUI();
                generateSitePresetsList();
            });
        }

        chrome.storage.local.set({
            [STORAGE_KEYS.SETTINGS]: settingsToSave,
            [STORAGE_KEYS.MASTER_ENABLED]: currentSettings.enabled
        }, resolve);
    });
}

async function loadUserPresets() {
    return new Promise((resolve) => {
        chrome.storage.local.get([STORAGE_KEYS.USER_PRESETS], (result) => {
            if (result[STORAGE_KEYS.USER_PRESETS]) userPresets = result[STORAGE_KEYS.USER_PRESETS];
            resolve();
        });
    });
}

async function saveUserPresets() {
    return new Promise((resolve) => {
        chrome.storage.local.set({ [STORAGE_KEYS.USER_PRESETS]: userPresets }, resolve);
    });
}

// ===================== STATUS & COMMUNICATION =====================
async function checkStatus() {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'GET_STATUS' }, async (response) => {
            if (chrome.runtime.lastError) {
                resolve();
                return;
            }
            const [activeTab] = await new Promise(r => chrome.tabs.query({ active: true, currentWindow: true }, r));
            const isValidWebTab = activeTab?.url && (activeTab.url.startsWith('http://') || activeTab.url.startsWith('https://'));

            if (response?.isActive) {
                currentSettings.enabled = true;
            } else if (response?.masterEnabled && isValidWebTab) {
                // User previously left audio ON: auto-start capture seamlessly for this active tab
                chrome.runtime.sendMessage({ type: 'START_AUDIO_CAPTURE' }, (startRes) => {
                    if (chrome.runtime.lastError) return;
                    if (startRes && startRes.success) {
                        currentSettings.enabled = true;
                        powerToggle.checked = true;
                        updateStatus(true);
                        sendSettingsUpdate();
                        startVisualizerUpdates();
                    }
                });
            } else {
                currentSettings.enabled = false;
            }

            powerToggle.checked = currentSettings.enabled;
            updateStatus(currentSettings.enabled);
            resolve();
        });
    });
}

function updateStatus(isActive) {
    statusIndicator.className = 'status-indicator ' + (isActive ? 'active' : '');
    statusText.textContent = isActive ? 'Active' : 'Off';

    if (!isActive) {
        // When Audio is Off, genre detection is 100% Off
        updateAiAutoEqBar(false, true);
        if (aiPresetOptgroup) {
            aiPresetOptgroup.style.display = 'none';
        }
        if (currentSettings.preset === 'ai-active') {
            const domain = currentDomain;
            const hasSite = domain && siteManager.hasSiteSettings(domain);
            const siteConf = hasSite ? siteManager.getForSite(domain) : null;
            if (siteConf && siteConf.bands) {
                currentSettings.bands = { ...siteConf.bands };
                currentSettings.preset = siteConf.preset || 'flat';
            } else {
                currentSettings.bands = getFlatBands();
                currentSettings.preset = 'flat';
            }
            presetSelect.value = PRESETS[currentSettings.preset] ? currentSettings.preset : 'flat';
            updateEQKnobs();
            dspGraph?.updateBands(currentSettings.bands);
        }
        chrome.storage.local.remove([STORAGE_KEYS.AI_CURRENT_GENRE]);
    } else {
        // When Audio is Active, check Auto AI state
        chrome.storage.local.get([STORAGE_KEYS.AI_AUTO_EQ, STORAGE_KEYS.AI_CURRENT_GENRE], (res) => {
            const aiEnabled = !!res[STORAGE_KEYS.AI_AUTO_EQ];
            if (aiAutoEqToggle) {
                aiAutoEqToggle.disabled = false;
                aiAutoEqToggle.checked = aiEnabled;
            }
            if (aiEnabled) {
                const savedGenre = res[STORAGE_KEYS.AI_CURRENT_GENRE];
                if (savedGenre && AI_GENRE_PROFILES[savedGenre]) {
                    applyAiGenreToUI(AI_GENRE_PROFILES[savedGenre], 0.9, true, { syncAudio: false });
                } else {
                    updateAiAutoEqBar(true, false);
                }
            } else {
                updateAiAutoEqBar(false, false);
            }
        });
    }
}

async function sendSettingsUpdate() {
    if (!currentSettings.enabled) return;
    chrome.runtime.sendMessage({
        type: 'UPDATE_SETTINGS',
        settings: {
            volume: currentSettings.volume !== undefined ? Math.min(100, currentSettings.volume) : 100,
            bands: currentSettings.bands,
            effects: currentSettings.effects,
            preamp: currentSettings.preamp || 0,
            pan: currentSettings.pan || 0,
            mono: !!currentSettings.mono,
            bandParams: currentSettings.bandParams || {},
            boostEnabled: !!currentSettings.boostEnabled,
            boostMultiplier: currentSettings.boostMultiplier || 2.0
        }
    }, () => { if (chrome.runtime.lastError) {} });
}

async function sendEffectsUpdate() {
    if (!currentSettings.enabled) return;
    chrome.runtime.sendMessage({
        type: 'UPDATE_EFFECTS',
        effects: currentSettings.effects
    }, () => { if (chrome.runtime.lastError) {} });
}

// ===================== UI UPDATES =====================
function updateUI() {
    powerToggle.checked = currentSettings.enabled;
    updateStatus(currentSettings.enabled);

    // Volume & Boost
    volumeSlider.max = 100;
    volumeSlider.value = currentSettings.volume !== undefined ? Math.min(100, currentSettings.volume) : 100;
    handleVolumeSlider();
    updateBoostUI();
    if (maxVolumeLimitSelect) {
        const mult = currentSettings.boostMultiplier || 2.0;
        maxVolumeLimitSelect.value = mult === 4.0 ? '400' : '200';
    }

    // Preset
    if (currentSettings.preset === 'ai-active') {
        if (currentSettings.enabled && aiAutoEqToggle?.checked) {
            if (aiPresetOptgroup) aiPresetOptgroup.style.display = 'block';
            presetSelect.value = 'ai-active';
        } else {
            if (aiPresetOptgroup) aiPresetOptgroup.style.display = 'none';
            currentSettings.preset = 'flat';
            presetSelect.value = 'flat';
        }
    } else if (currentSettings.preset === 'custom') {
        if (customPresetOption) customPresetOption.style.display = 'block';
        if (aiPresetOptgroup) aiPresetOptgroup.style.display = 'none';
        presetSelect.value = 'custom';
    } else {
        if (aiPresetOptgroup) aiPresetOptgroup.style.display = 'none';
        presetSelect.value = PRESETS[currentSettings.preset] ? currentSettings.preset : 'flat';
    }

    // EQ
    updateEQKnobs();

    // DSP Components Master Sync
    updateBoostUI();
    if (maxVolumeLimitSelect) {
        const mult = currentSettings.boostMultiplier || 2.0;
        maxVolumeLimitSelect.value = mult === 4.0 ? '400' : '200';
    }
    dspStrip?.setMasterValues({
        pan: currentSettings.pan,
        preamp: currentSettings.preamp,
        mono: currentSettings.mono,
        range: currentSettings.range
    });
    dspGraph?.updateBands(currentSettings.bands);
    dspGraph?.updateParams(currentSettings.bandParams || {});

    // Visualizer
    if (currentSettings.enabled) {
        startVisualizerUpdates();
    }
}

function updateEQKnobs() {
    const range = currentSettings.range || 12;
    EQ_BANDS.forEach(band => {
        const knobContainer = eqKnobs[band.key];
        if (knobContainer) {
            const value = currentSettings.bands[band.key] || 0;
            updateKnobValue(knobContainer, value, -range, range);
        }
    });
}

document.addEventListener('DOMContentLoaded', init);
