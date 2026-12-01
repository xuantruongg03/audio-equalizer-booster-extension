// Lightweight chrome.* API shim for running popup.html inside browser-testbed.html
(function () {
    const storageData = {
        masterEnabled: true,
        aiAutoEqEnabled: true,
        settings: {
            enabled: true,
            volume: 100,
            preset: 'flat',
            preamp: 0,
            pan: 0,
            mono: false,
            range: 12,
            bands: { '32': 0, '64': 0, '125': 0, '250': 0, '500': 0, '1k': 0, '2k': 0, '4k': 0, '8k': 0, '16k': 0 },
            effects: {
                limiter: { enabled: true, threshold: -6, knee: 20, ratio: 12, attack: 0.003, release: 0.25 },
                spatial: { enabled: false, mode: 'wide', width: 50 },
                autoPan: { enabled: false, speed: 'medium' },
                reverb: { enabled: false, type: 'hall', mix: 25 },
                bassEnhancer: { enabled: false, amount: 40, freq: 90 }
            },
            bandParams: {},
            boostEnabled: false,
            boostMultiplier: 2.0
        }
    };

    const messageListeners = [];

    window.addEventListener('message', (ev) => {
        if (ev.data && ev.data.__zynoTestMsg) {
            for (const fn of messageListeners) {
                try { fn(ev.data.payload, {}, () => {}); } catch (e) {}
            }
        }
    });

    function getBridge() {
        try {
            return window.parent && window.parent.__zynoTestBridge;
        } catch {
            return null;
        }
    }

    window.chrome = {
        runtime: {
            lastError: null,
            onMessage: {
                addListener(fn) {
                    messageListeners.push(fn);
                }
            },
            sendMessage(msg, cb) {
                const bridge = getBridge();
                let response = { success: true };
                if (bridge && typeof bridge.handleMessage === 'function') {
                    response = bridge.handleMessage(msg, storageData);
                } else if (msg?.type === 'GET_STATUS') {
                    response = {
                        isActive: !!storageData.masterEnabled,
                        masterEnabled: !!storageData.masterEnabled,
                        tabId: 1,
                        activeTabId: 1,
                        isCurrentTabCaptured: true
                    };
                }
                if (typeof cb === 'function') {
                    setTimeout(() => cb(response), 0);
                }
                return Promise.resolve(response);
            }
        },
        tabs: {
            query(_q, cb) {
                const bridge = getBridge();
                const tab = {
                    id: 1,
                    url: 'https://www.youtube.com/watch?v=test-mashup',
                    title: (bridge && bridge.getTabTitle) ? bridge.getTabTitle() : 'Liên Khúc Tổng Hợp Nhiều Thể Loại - YouTube'
                };
                if (typeof cb === 'function') setTimeout(() => cb([tab]), 0);
                return Promise.resolve([tab]);
            }
        },
        storage: {
            local: {
                get(keys, cb) {
                    const out = {};
                    const keyList = Array.isArray(keys) ? keys : (typeof keys === 'string' ? [keys] : Object.keys(storageData));
                    for (const k of keyList) {
                        if (storageData[k] !== undefined) out[k] = structuredClone(storageData[k]);
                    }
                    if (typeof cb === 'function') setTimeout(() => cb(out), 0);
                    return Promise.resolve(out);
                },
                set(items, cb) {
                    Object.assign(storageData, structuredClone(items));
                    const bridge = getBridge();
                    if (bridge && typeof bridge.onStorageSet === 'function') {
                        bridge.onStorageSet(items);
                    }
                    if (typeof cb === 'function') setTimeout(() => cb(), 0);
                    return Promise.resolve();
                },
                remove(keys, cb) {
                    const keyList = Array.isArray(keys) ? keys : [keys];
                    for (const k of keyList) delete storageData[k];
                    if (typeof cb === 'function') setTimeout(() => cb(), 0);
                    return Promise.resolve();
                }
            }
        }
    };
})();
