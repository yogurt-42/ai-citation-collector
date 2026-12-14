(() => {
  "use strict";

  const STORAGE_KEY = "doubaoCitationSuiteState";
  const URL_CACHE_KEY = "doubaoCitationSuiteUrlCache";
  let stateMutation = Promise.resolve();
  let cacheMutation = Promise.resolve();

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
    version: 1,
    projects: [],
    batches: [],
    queue: [],
    activeBatchId: null,
    worker: { tabId: null, windowId: null, phase: "idle", message: "" },
    settings: defaultSettings(),
  });

  const defaultUrlCache = () => ({ version: 1, entries: {} });

  async function loadState() {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    const saved = data[STORAGE_KEY] || {};
    const base = defaultState();
    const projects = Array.isArray(saved.projects) ? saved.projects : [];
    const batches = Array.isArray(saved.batches) ? saved.batches : [];
    const ids = new Set(batches.map((batch) => batch.id));
    const queue = (Array.isArray(saved.queue) ? saved.queue : []).filter((id) => ids.has(id));
    return {
      ...base,
      ...saved,
      version: 1,
      projects,
      batches,
      queue,
      activeBatchId: ids.has(saved.activeBatchId) ? saved.activeBatchId : null,
      worker: { ...base.worker, ...(saved.worker || {}) },
      settings: { ...base.settings, ...(saved.settings || {}) },
    };
  }

  async function saveState(state) {
    await chrome.storage.local.set({ [STORAGE_KEY]: state });
    return state;
  }

  function updateState(mutator) {
    const operation = stateMutation.then(async () => {
      const state = await loadState();
      const result = await mutator(state);
      await saveState(state);
      return result;
    });
    stateMutation = operation.catch(() => {});
    return operation;
  }

  function getBatch(state, batchId) {
    return state.batches.find((batch) => batch.id === batchId) || null;
  }

  function getTask(batch, taskId) {
    return batch?.tasks.find((task) => task.id === taskId) || null;
  }

  function getProject(state, projectId) {
    return state.projects.find((project) => project.id === projectId) || null;
  }

  async function loadUrlCache() {
    const data = await chrome.storage.local.get(URL_CACHE_KEY);
    const saved = data[URL_CACHE_KEY] || {};
    return {
      ...defaultUrlCache(),
      ...saved,
      version: 1,
      entries: saved.entries && typeof saved.entries === "object" && !Array.isArray(saved.entries)
        ? saved.entries
        : {},
    };
  }

  async function getUrlResolution(shortUrl) {
    const cache = await loadUrlCache();
    const entry = cache.entries[shortUrl];
    return entry && typeof entry.url === "string" ? { ...entry } : null;
  }

  function cacheUrlResolution(shortUrl, resolvedUrl) {
    const operation = cacheMutation.then(async () => {
      const cache = await loadUrlCache();
      cache.entries[shortUrl] = { url: resolvedUrl, resolvedAt: Date.now() };
      await chrome.storage.local.set({ [URL_CACHE_KEY]: cache });
      return cache.entries[shortUrl];
    });
    cacheMutation = operation.catch(() => {});
    return operation;
  }

  const api = Object.freeze({
    STORAGE_KEY,
    URL_CACHE_KEY,
    defaultState,
    defaultSettings,
    loadState,
    saveState,
    updateState,
    getBatch,
    getTask,
    getProject,
    loadUrlCache,
    getUrlResolution,
    cacheUrlResolution,
  });
  globalThis.DoubaoStore = api;
  globalThis.CitationStore = api;
})();
