(() => {
  "use strict";

  const STORAGE_KEY = "doubaoCitationMatcherState";
  const URL_CACHE_KEY = "doubaoCitationMatcherUrlCache";
  const defaultState = () => ({ version: 1, jobs: [] });
  const defaultUrlCache = () => ({ version: 1, entries: {} });
  let stateMutation = Promise.resolve();
  let cacheMutation = Promise.resolve();

  async function loadState() {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    const saved = data[STORAGE_KEY] || {};
    return {
      ...defaultState(),
      ...saved,
      version: 1,
      jobs: Array.isArray(saved.jobs) ? saved.jobs : [],
    };
  }

  async function saveState(state) {
    const next = {
      ...defaultState(),
      ...(state || {}),
      version: 1,
      jobs: Array.isArray(state?.jobs) ? state.jobs : [],
    };
    await chrome.storage.local.set({ [STORAGE_KEY]: next });
    return next;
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

  function findJob(state, jobId) {
    return state.jobs.find((job) => job.id === jobId) || null;
  }

  async function getJob(jobId) {
    return findJob(await loadState(), jobId);
  }

  async function deleteJob(jobId) {
    return updateState((state) => {
      const before = state.jobs.length;
      state.jobs = state.jobs.filter((job) => job.id !== jobId);
      return state.jobs.length !== before;
    });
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

  const api = {
    STORAGE_KEY,
    URL_CACHE_KEY,
    defaultState,
    loadState,
    saveState,
    updateState,
    findJob,
    getJob,
    deleteJob,
    loadUrlCache,
    getUrlResolution,
    cacheUrlResolution,
  };
  globalThis.CitationStore = Object.freeze(api);
})();
