(() => {
  const STORAGE_KEY = "doubaoBatchCollectorState";
  const defaultSettings = () => ({
    intervalSeconds: 5,
    timeoutSeconds: 300,
    maxAttempts: 2,
    template: "{keyword}",
    soundEnabled: true,
    notifyEnabled: true,
    autoResume: true,
  });
  const defaultState = () => ({
    version: 2,
    batches: [],
    queue: [],
    activeBatchId: null,
    worker: { tabId: null, windowId: null, phase: "idle", message: "" },
    settings: defaultSettings(),
  });

  async function loadState() {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    const saved = data[STORAGE_KEY] || {};
    const base = defaultState();
    const batches = Array.isArray(saved.batches) ? saved.batches : [];
    const ids = new Set(batches.map((batch) => batch.id));
    const queue = (Array.isArray(saved.queue) ? saved.queue : []).filter((id) => ids.has(id));
    return {
      ...base,
      ...saved,
      version: 2,
      batches,
      queue,
      worker: { ...base.worker, ...(saved.worker || {}) },
      settings: { ...base.settings, ...(saved.settings || {}) },
    };
  }

  async function saveState(state) {
    await chrome.storage.local.set({ [STORAGE_KEY]: state });
    return state;
  }

  function getBatch(state, batchId) {
    return state.batches.find((batch) => batch.id === batchId) || null;
  }

  function getTask(batch, taskId) {
    return batch?.tasks.find((task) => task.id === taskId) || null;
  }

  const api = { STORAGE_KEY, defaultState, defaultSettings, loadState, saveState, getBatch, getTask };
  globalThis.DoubaoStore = api;
})();
