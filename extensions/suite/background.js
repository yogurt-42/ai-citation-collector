importScripts("shared.js", "store.js", "url-normalizer.js", "matcher.js", "project-matcher.js");

const Shared = globalThis.DoubaoShared;
const Store = globalThis.DoubaoStore;
const Projects = globalThis.ProjectMatcher;
const CHAT_URL = "https://www.doubao.com/chat/";
const QUEUE_ALARM = "doubao-queue";
const WATCHDOG_ALARM = "doubao-watchdog";
const ATTENTION_CODES = ["AUTH_REQUIRED", "HUMAN_REQUIRED"];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let pumping = false;
const dispatchedTasks = new Set();

function mutate(mutator) {
  return Store.updateState(async (state) => {
    const result = await mutator(state);
    updateBadge(state);
    return result;
  });
}

function activeBatch(state) {
  return Store.getBatch(state, state.activeBatchId);
}

function isLive(batch) {
  return Boolean(batch && ["running", "paused"].includes(batch.status));
}

function appendLog(batch, message, level = "info", phase = "batch", taskId = "") {
  if (!batch) return;
  if (!Array.isArray(batch.logs)) batch.logs = [];
  batch.logs.push({ time: Date.now(), level, phase, taskId, message: String(message || "") });
  if (batch.logs.length > 1000) batch.logs.splice(0, batch.logs.length - 1000);
}

function scheduleQueue(delayMs = 0) {
  chrome.alarms.create(QUEUE_ALARM, { when: Date.now() + Math.max(0, delayMs) });
}

/* ---------- 提醒：角标 / 通知 / 提示音 ---------- */

function updateBadge(state) {
  const batch = activeBatch(state);
  let text = "";
  let color = "#5B7CFF";
  let title = "豆包采集匹配";
  if (batch?.needsAttention) {
    text = "!";
    color = "#E58A12";
    title = batch.attentionType === "AUTH_REQUIRED" ? "豆包需要登录，采集已暂停" : "豆包需要人工验证，采集已暂停";
  } else if (batch) {
    const total = batch.tasks.length;
    const done = batch.tasks.filter((task) => Shared.FINISHED.includes(task.status)).length;
    const pair = `${done}/${total}`;
    text = pair.length <= 4 ? pair : `${Math.floor((done / Math.max(total, 1)) * 100)}%`;
    if (batch.status === "paused") {
      color = "#9A9CA5";
      title = `已暂停：${Shared.batchTitle(batch)}`;
    } else {
      title = `采集中 ${done}/${total}：${Shared.batchTitle(batch)}`;
    }
  }
  chrome.action.setBadgeText({ text }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color }).catch(() => {});
  chrome.action.setBadgeTextColor?.({ color: "#FFFFFF" })?.catch?.(() => {});
  chrome.action.setTitle({ title }).catch(() => {});
}

let offscreenPromise = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument?.()) return;
  if (!offscreenPromise) {
    offscreenPromise = chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["AUDIO_PLAYBACK"],
      justification: "采集需要处理或完成时播放提示音",
    }).finally(() => { offscreenPromise = null; });
  }
  await offscreenPromise;
}

async function playSound(kind, force = false) {
  try {
    const { settings } = await Store.loadState();
    if (!force && !settings.soundEnabled) return;
    await ensureOffscreen();
    await chrome.runtime.sendMessage({ target: "offscreen", type: "PLAY_SOUND", kind });
  } catch {}
}

async function notify(id, title, message, requireInteraction = false, force = false) {
  try {
    const { settings } = await Store.loadState();
    if (!force && !settings.notifyEnabled) return;
    await chrome.notifications.clear(id).catch(() => {});
    await chrome.notifications.create(id, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon128.png"),
      title,
      message,
      priority: 2,
      requireInteraction,
    });
  } catch {}
}

async function alertAttention(batchId) {
  const state = await Store.loadState();
  const batch = Store.getBatch(state, batchId);
  if (!batch?.needsAttention) return;
  const auth = batch.attentionType === "AUTH_REQUIRED";
  const title = auth ? "豆包需要登录" : "需要人工验证";
  const tail = auth
    ? "登录后会自动继续。"
    : (state.settings.autoResume && !batch.autoResumeBlocked ? "完成验证后会自动继续。" : "完成验证后，请回工作台点“我已完成验证”。");
  await notify(`attention:${batchId}`, title, `「${Shared.batchTitle(batch)}」已暂停，点这里去处理。${tail}`, true);
  await playSound("attention");
  watchAttention();
}

async function alertDone(batch, nextBatch) {
  const total = batch.tasks.length;
  const success = batch.tasks.filter((task) => Shared.SUCCESS.includes(task.status)).length;
  const failed = batch.tasks.filter((task) => task.status === "failed").length;
  const tail = nextBatch ? `下一个任务已开始：${Shared.batchTitle(nextBatch)}` : "队列里的任务都跑完了。";
  await notify(
    `done:${batch.id}`,
    `采集完成 ${success}/${total}`,
    `「${Shared.batchTitle(batch)}」${failed ? `失败 ${failed} 题，` : "全部成功，"}${tail}`,
  );
  await playSound("done");
}

/* ---------- 采集小窗 ---------- */

let workerPromise = null;

async function createWorker() {
  const state = await Store.loadState();
  if (state.worker.tabId) {
    try {
      const tab = await chrome.tabs.get(state.worker.tabId);
      const isDoubaoChat = /^https:\/\/(?:www\.)?doubao\.com\/chat\//.test(tab?.url || "");
      const sameWindow = !state.worker.windowId || tab?.windowId === state.worker.windowId;
      if (tab?.id && isDoubaoChat && sameWindow) {
        await mutate((latest) => appendLog(activeBatch(latest), `复用采集小窗：窗口 ${state.worker.windowId}，标签页 ${tab.id}`, "info", "worker_reused"));
        return tab.id;
      }
    } catch {}
  }
  let window;
  try {
    window = await chrome.windows.create({ url: CHAT_URL, focused: false, type: "popup", width: 1000, height: 720 });
  } catch {
    window = await chrome.windows.create({ url: CHAT_URL, focused: false, width: 1000, height: 720 });
  }
  const tabId = window?.tabs?.[0]?.id;
  if (!tabId) throw new Error("无法创建豆包采集窗口");
  await mutate((latest) => {
    latest.worker.tabId = tabId;
    latest.worker.windowId = window.id || null;
    latest.worker.phase = "ready";
    appendLog(activeBatch(latest), `创建采集小窗：窗口 ${window.id}，标签页 ${tabId}`, "info", "worker_created");
  });
  return tabId;
}

async function closeDuplicatePopupWorkers(keepWindowId) {
  const tabs = await chrome.tabs.query({ url: ["https://www.doubao.com/chat/*", "https://doubao.com/chat/*"] });
  const windowIds = [...new Set(tabs.map((tab) => tab.windowId).filter((id) => id && id !== keepWindowId))];
  let closed = 0;
  for (const windowId of windowIds) {
    try {
      const window = await chrome.windows.get(windowId);
      if (window.type !== "popup") continue;
      await chrome.windows.remove(windowId);
      closed += 1;
    } catch {}
  }
  if (closed) {
    await mutate((state) => appendLog(activeBatch(state), `清理 ${closed} 个历史遗留的重复豆包小窗；正常浏览窗口不受影响`, "warning", "worker_deduplicated"));
  }
}

async function ensureWorker(show = false) {
  if (!workerPromise) workerPromise = createWorker();
  const promise = workerPromise;
  let tabId;
  try {
    tabId = await promise;
  } finally {
    if (workerPromise === promise) workerPromise = null;
  }
  if (show) await showWorker(tabId);
  return tabId;
}

async function showWorker(tabId) {
  const state = await Store.loadState();
  await closeDuplicatePopupWorkers(state.worker.windowId);
  if (state.worker.windowId) await chrome.windows.update(state.worker.windowId, { state: "normal", focused: true }).catch(() => {});
  if (tabId || state.worker.tabId) await chrome.tabs.update(tabId || state.worker.tabId, { active: true }).catch(() => {});
}

async function closeWorker() {
  const state = await Store.loadState();
  const { tabId, windowId } = state.worker;
  await mutate((latest) => {
    latest.worker.tabId = null;
    latest.worker.windowId = null;
    latest.worker.phase = "idle";
    latest.worker.message = "";
  });
  if (windowId) await chrome.windows.remove(windowId).catch(() => {});
  else if (tabId) await chrome.tabs.remove(tabId).catch(() => {});
}

async function waitForContent(tabId) {
  let lastError = "";
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === "complete") {
        const response = await chrome.tabs.sendMessage(tabId, { type: "PING" });
        if (response?.ok) return;
      }
    } catch (error) {
      lastError = error.message || String(error);
    }
    await sleep(500);
  }
  throw new Error(`豆包采集页未就绪${lastError ? `：${lastError}` : ""}`);
}

async function prepareTaskPage(tabId, fresh) {
  if (fresh) await chrome.tabs.update(tabId, { url: CHAT_URL, active: false });
  await waitForContent(tabId);
}

/* ---------- 批次与队列 ---------- */

function resetAttention(batch) {
  batch.needsAttention = false;
  batch.attentionType = "";
  batch.error = "";
}

async function activateBatch(batchId, showWorkerWindow = false) {
  await mutate((state) => {
    const batch = Store.getBatch(state, batchId);
    if (!batch) throw new Error("任务不存在");
    const current = activeBatch(state);
    if (current && current.id !== batchId && isLive(current)) {
      throw new Error("另一个任务正在运行或暂停中，请先处理它");
    }
    state.queue = state.queue.filter((id) => id !== batchId);
    state.activeBatchId = batchId;
    batch.status = "running";
    batch.pauseRequested = false;
    resetAttention(batch);
    batch.startedAt = batch.startedAt || Date.now();
    batch.updatedAt = Date.now();
    appendLog(batch, showWorkerWindow ? "开始采集，自动弹出采集小窗" : "任务已启动或继续", "info", "batch");
  });
  chrome.notifications.clear(`attention:${batchId}`).catch(() => {});
  await ensureWorker(showWorkerWindow);
  scheduleQueue();
  pumpQueue();
}

async function startNextQueued() {
  const nextId = await mutate((state) => {
    if (isLive(activeBatch(state))) return null;
    while (state.queue.length) {
      const id = state.queue.shift();
      const batch = Store.getBatch(state, id);
      if (batch && batch.status === "queued") return id;
    }
    return null;
  });
  if (!nextId) return null;
  await activateBatch(nextId, false);
  const state = await Store.loadState();
  return Store.getBatch(state, nextId);
}

function makeBatch(projectId, keywords, config, name) {
  const now = Date.now();
  return {
    id: Shared.createId("batch"),
    projectId,
    name: String(name || "").trim().slice(0, 80),
    createdAt: now,
    updatedAt: now,
    startedAt: 0,
    status: "queued",
    config,
    pauseRequested: false,
    needsAttention: false,
    attentionType: "",
    nextDueAt: 0,
    error: "",
    logs: [{ time: now, level: "info", phase: "batch", taskId: "", message: `任务已创建，共 ${keywords.length} 题` }],
    tasks: keywords.map((keyword, index) => ({
      id: Shared.createId("task"),
      index,
      keyword,
      prompt: Shared.buildPrompt(config.template, keyword),
      status: "pending",
      phase: "pending",
      attempts: 0,
      promptSent: false,
      thinking: "",
      answer: "",
      sources: [],
      warnings: [],
      error: "",
      conversationUrl: "",
      startedAt: 0,
      finishedAt: 0,
    })),
  };
}

function resetTask(task) {
  Object.assign(task, {
    status: "pending", phase: "pending", attempts: 0, promptSent: false,
    error: "", warnings: [], startedAt: 0, finishedAt: 0,
  });
}

async function requeueOrStart(batchId) {
  const decision = await mutate((state) => {
    const batch = Store.getBatch(state, batchId);
    if (!batch) throw new Error("任务不存在");
    const current = activeBatch(state);
    if (current && current.id !== batchId && isLive(current)) {
      batch.status = "queued";
      state.queue = [batchId, ...state.queue.filter((id) => id !== batchId)];
      appendLog(batch, "重新采集已排到队列最前面，当前任务结束后开始", "info", "queued");
      return "queued";
    }
    return "start";
  });
  if (decision === "start") await activateBatch(batchId);
  return { queued: decision === "queued" };
}

async function deleteProject(projectId) {
  const deleted = await mutate((state) => {
    const project = Store.getProject(state, projectId);
    if (!project) throw new Error("项目不存在或已删除");
    const owned = state.batches.filter((batch) => batch.projectId === projectId);
    const ownedIds = new Set(owned.map((batch) => batch.id));
    const wasActive = ownedIds.has(state.activeBatchId);
    const workerTabId = wasActive ? state.worker.tabId : null;
    for (const batch of owned) {
      if (!isLive(batch)) continue;
      batch.status = "cancelled";
      batch.pauseRequested = false;
      resetAttention(batch);
      batch.tasks.forEach((task) => {
        dispatchedTasks.delete(task.id);
        if (["pending", "running", "paused"].includes(task.status)) task.status = "cancelled";
      });
    }
    state.queue = state.queue.filter((id) => !ownedIds.has(id));
    state.batches = state.batches.filter((batch) => !ownedIds.has(batch.id));
    state.projects = state.projects.filter((item) => item.id !== projectId);
    if (wasActive) {
      state.activeBatchId = null;
      state.worker.phase = "idle";
      state.worker.message = "";
    }
    return { wasActive, workerTabId, batchIds: [...ownedIds] };
  });
  Projects.cancel(projectId);
  deleted.batchIds.forEach((id) => chrome.notifications.clear(`attention:${id}`).catch(() => {}));
  if (deleted.wasActive) {
    if (deleted.workerTabId) chrome.tabs.sendMessage(deleted.workerTabId, { type: "CANCEL_TASK" }).catch(() => {});
    const next = await startNextQueued();
    if (!next) {
      const latest = await Store.loadState();
      if (!isLive(activeBatch(latest))) await closeWorker();
    }
  }
  return { projectId };
}

async function handleCommand(message) {
  if (message.type === "CREATE_PROJECT") return Projects.createProject(message);
  if (message.type === "ADD_KEYWORDS") {
    const keywords = Shared.parseKeywords(Array.isArray(message.keywords) ? message.keywords.join("\n") : message.keywords);
    if (!keywords.length) throw new Error("请至少输入一条提示词");
    const current = await Store.loadState();
    const requested = message.config || {};
    const template = String(requested.template ?? current.settings.template ?? "{keyword}").trim();
    if (!template.includes("{keyword}")) throw new Error("提问模板必须包含 {keyword}");
    const config = {
      template,
      intervalSeconds: Math.min(3600, Math.max(0, Number(requested.intervalSeconds ?? current.settings.intervalSeconds) || 0)),
      timeoutSeconds: Math.min(1800, Math.max(30, Number(requested.timeoutSeconds ?? current.settings.timeoutSeconds) || 300)),
      maxAttempts: Math.min(5, Math.max(1, Number(requested.maxAttempts ?? current.settings.maxAttempts) || 2)),
    };
    const result = await mutate((state) => {
      const project = Store.getProject(state, message.projectId);
      if (!project) throw new Error("项目不存在或已删除");
      const count = state.batches.filter((batch) => batch.projectId === project.id).length;
      const batch = makeBatch(project.id, keywords, config, `第 ${count + 1} 次采集`);
      state.batches.unshift(batch);
      state.settings = { ...state.settings, ...config };
      if (isLive(activeBatch(state)) || state.queue.length) {
        state.queue.push(batch.id);
        appendLog(batch, `已加入队列，排第 ${state.queue.length} 位`, "info", "queued");
        return { batchId: batch.id, projectId: project.id, queued: true, position: state.queue.length };
      }
      return { batchId: batch.id, projectId: project.id, queued: false, position: 0 };
    });
    Projects.schedule(result.projectId);
    if (!result.queued) await activateBatch(result.batchId, true);
    return { batchId: result.batchId, queued: result.queued, position: result.position };
  }
  if (message.type === "DELETE_PROJECT") return deleteProject(message.projectId);
  if (message.type === "PAUSE_BATCH") {
    return mutate((state) => {
      const batch = Store.getBatch(state, message.batchId);
      if (!batch) throw new Error("任务不存在");
      batch.pauseRequested = true;
      batch.status = "paused";
      batch.updatedAt = Date.now();
      appendLog(batch, "已暂停；当前这一题会采集完再停", "info", "paused");
    });
  }
  if (message.type === "RESUME_BATCH") {
    await mutate((state) => {
      const batch = Store.getBatch(state, message.batchId);
      if (!batch) throw new Error("任务不存在");
      const current = activeBatch(state);
      if (current && current.id !== batch.id && isLive(current)) throw new Error("另一个任务正在运行");
      batch.autoResumeBlocked = false;
      batch.tasks.forEach((task) => {
        if (task.status === "paused") task.status = "pending";
      });
    });
    await activateBatch(message.batchId);
    if (message.minimize !== false) {
      const state = await Store.loadState();
      if (state.worker.windowId) await chrome.windows.update(state.worker.windowId, { state: "minimized", focused: false }).catch(() => {});
    }
    return {};
  }
  if (message.type === "HUMAN_RESOLVED") {
    const state = await Store.loadState();
    const batch = Store.getBatch(state, message.batchId);
    if (!batch?.needsAttention) throw new Error("当前任务没有待处理的验证");
    if (!state.worker.tabId) throw new Error("采集小窗已关闭，请点“继续”重新打开");
    const check = await chrome.tabs.sendMessage(state.worker.tabId, { type: "CHECK_PAGE" }).catch(() => null);
    if (!check?.ok) throw new Error("暂时读不到采集小窗的状态，请稍后再试");
    if (check.human) {
      await mutate((latest) => appendLog(Store.getBatch(latest, batch.id), "复查后仍检测到人工验证，继续等待", "warning", "human_check_pending"));
      throw new Error("采集小窗里还有验证没完成，请完成滑块或九宫格后再点");
    }
    if (batch.attentionType === "AUTH_REQUIRED" && check.login) throw new Error("豆包还没登录，请在采集小窗里登录后再点");
    await mutate((latest) => {
      const current = Store.getBatch(latest, batch.id);
      if (current) current.autoResumeBlocked = false;
      appendLog(current, "已确认验证完成，从当前题继续", "info", "human_check_passed");
    });
    await activateBatch(batch.id);
    return {};
  }
  if (message.type === "CANCEL_BATCH") {
    let wasActive = false;
    let projectId = "";
    const state = await mutate((latest) => {
      const batch = Store.getBatch(latest, message.batchId);
      if (!batch) throw new Error("任务不存在");
      projectId = batch.projectId || "";
      if (batch.status === "queued") {
        latest.queue = latest.queue.filter((id) => id !== batch.id);
        latest.batches = latest.batches.filter((item) => item.id !== batch.id);
        return latest;
      }
      wasActive = latest.activeBatchId === batch.id;
      batch.status = "cancelled";
      batch.pauseRequested = false;
      resetAttention(batch);
      batch.updatedAt = Date.now();
      batch.tasks.forEach((task) => {
        dispatchedTasks.delete(task.id);
        if (["pending", "running", "paused"].includes(task.status)) {
          task.status = "cancelled";
          task.finishedAt = Date.now();
        }
      });
      appendLog(batch, "任务已取消", "warning", "cancelled");
      if (wasActive) latest.activeBatchId = null;
      latest.worker.phase = "idle";
      return latest;
    });
    Projects.schedule(projectId);
    chrome.notifications.clear(`attention:${message.batchId}`).catch(() => {});
    if (wasActive) {
      if (state.worker.tabId) chrome.tabs.sendMessage(state.worker.tabId, { type: "CANCEL_TASK" }).catch(() => {});
      const next = await startNextQueued();
      const latest = await Store.loadState();
      if (!next && !isLive(activeBatch(latest))) await closeWorker();
    }
    return {};
  }
  if (message.type === "RETRY_FAILED") {
    const projectId = await mutate((state) => {
      const batch = Store.getBatch(state, message.batchId);
      if (!batch) throw new Error("任务不存在");
      const failed = batch.tasks.filter((task) => ["failed", "cancelled"].includes(task.status));
      if (!failed.length) throw new Error("这个任务没有失败或取消的题目");
      failed.forEach(resetTask);
      appendLog(batch, `重新采集 ${failed.length} 道失败或取消的题目`, "info", "retry");
      return batch.projectId;
    });
    Projects.schedule(projectId);
    return requeueOrStart(message.batchId);
  }
  if (message.type === "RETRY_TASK") {
    const projectId = await mutate((state) => {
      const batch = Store.getBatch(state, message.batchId);
      const task = Store.getTask(batch, message.taskId);
      if (!task) throw new Error("题目不存在");
      if (task.status === "running") throw new Error("这一题正在采集");
      resetTask(task);
      Object.assign(task, { thinking: "", answer: "", sources: [], conversationUrl: "" });
      appendLog(batch, `重新采集第 ${task.index + 1} 题`, "info", "retry", task.id);
      return batch.projectId;
    });
    Projects.schedule(projectId);
    const state = await Store.loadState();
    if (state.activeBatchId === message.batchId && isLive(activeBatch(state))) {
      scheduleQueue();
      return {};
    }
    return requeueOrStart(message.batchId);
  }
  if (message.type === "DELETE_BATCH") {
    const projectId = await mutate((state) => {
      if (state.activeBatchId === message.batchId && isLive(activeBatch(state))) throw new Error("运行或暂停中的任务不能删除，请先取消");
      const batch = Store.getBatch(state, message.batchId);
      state.queue = state.queue.filter((id) => id !== message.batchId);
      state.batches = state.batches.filter((item) => item.id !== message.batchId);
      if (state.activeBatchId === message.batchId) state.activeBatchId = null;
      return batch?.projectId;
    });
    Projects.schedule(projectId);
    return {};
  }
  if (message.type === "REORDER_QUEUE") {
    return mutate((state) => {
      const wanted = (Array.isArray(message.order) ? message.order : []).filter((id) => state.queue.includes(id));
      const rest = state.queue.filter((id) => !wanted.includes(id));
      state.queue = [...wanted, ...rest];
    });
  }
  if (message.type === "START_QUEUED_NOW") {
    const state = await Store.loadState();
    if (isLive(activeBatch(state))) throw new Error("有任务正在运行，只能排队");
    await activateBatch(message.batchId, true);
    return {};
  }
  if (message.type === "UPDATE_SETTINGS") {
    return mutate((state) => {
      const allowed = ["soundEnabled", "notifyEnabled", "autoResume"];
      for (const key of allowed) {
        if (key in (message.settings || {})) state.settings[key] = Boolean(message.settings[key]);
      }
      return state.settings;
    });
  }
  if (message.type === "TEST_ALERT") {
    await notify("test", "提醒测试", "能看到这条通知、听到提示音，说明提醒设置正常。", false, true);
    await playSound("attention", true);
    return {};
  }
  if (message.type === "OPEN_WORKER") {
    const tabId = await ensureWorker();
    await showWorker(tabId);
    return { tabId };
  }
  if (message.type === "MINIMIZE_WORKER") {
    const state = await Store.loadState();
    if (state.worker.windowId) await chrome.windows.update(state.worker.windowId, { state: "minimized", focused: false });
    return {};
  }
  if (message.type === "GET_STATE") return Store.loadState();
  throw new Error("未知操作");
}

/* ---------- 单题结果 ---------- */

async function completeTask(batchId, taskId, result) {
  dispatchedTasks.delete(taskId);
  const projectId = await mutate((latest) => {
    if (latest.activeBatchId !== batchId) return null;
    const currentBatch = Store.getBatch(latest, batchId);
    const currentTask = Store.getTask(currentBatch, taskId);
    if (!currentBatch || !currentTask || currentTask.status !== "running") return null;
    const status = result.status === "partial" ? "partial" : "success";
    Object.assign(currentTask, {
      status,
      phase: status,
      thinking: result.thinking || "",
      answer: result.answer || "",
      sources: Array.isArray(result.sources) ? result.sources : [],
      warnings: Array.isArray(result.warnings) ? [...new Set(result.warnings)] : [],
      error: "",
      conversationUrl: result.conversationUrl || "",
      finishedAt: Date.now(),
      promptSent: false,
    });
    currentBatch.updatedAt = Date.now();
    currentBatch.nextDueAt = Date.now() + currentBatch.config.intervalSeconds * 1000;
    appendLog(currentBatch, `第 ${currentTask.index + 1} 题已完成：回答 ${currentTask.answer.length} 字，信源 ${currentTask.sources.length} 条；完成后间隔 ${currentBatch.config.intervalSeconds} 秒`, "info", "saved", currentTask.id);
    latest.worker.phase = currentBatch.pauseRequested ? "paused" : "waiting";
    latest.worker.message = "";
    if (currentBatch.pauseRequested) currentBatch.status = "paused";
    return currentBatch.projectId;
  });
  Projects.schedule(projectId);
  const after = await Store.loadState();
  const batch = Store.getBatch(after, batchId);
  if (batch?.status === "running") scheduleQueue(Math.max(0, (batch.nextDueAt || Date.now()) - Date.now()));
}

async function failTask(batchId, taskId, error) {
  dispatchedTasks.delete(taskId);
  const code = error.code || "COLLECT_FAILED";
  const attention = await mutate((latest) => {
    if (latest.activeBatchId !== batchId) return false;
    const batch = Store.getBatch(latest, batchId);
    const task = Store.getTask(batch, taskId);
    if (!batch || !task || task.status !== "running" || batch.status === "cancelled") return false;
    task.error = error.message || String(error);
    task.phase = "failed";
    batch.updatedAt = Date.now();
    appendLog(batch, `第 ${task.index + 1} 题在 ${code} 阶段失败：${task.error}`, "error", code, task.id);
    if (ATTENTION_CODES.includes(code)) {
      batch.status = "paused";
      batch.pauseRequested = false;
      batch.needsAttention = true;
      batch.attentionType = code;
      batch.attentionAt = Date.now();
      batch.error = task.error;
      if (batch.lastAutoResumeAt && Date.now() - batch.lastAutoResumeAt < 45000) {
        batch.autoResumeBlocked = true;
        appendLog(batch, "自动继续后马上又遇到验证，改为等你手动确认", "warning", "auto_resume_blocked", task.id);
      }
      latest.worker.phase = "attention";
      latest.worker.message = task.error;
      return true;
    }
    task.promptSent = task.promptSent && code !== "RECOVERY_FAILED";
    if (task.attempts < batch.config.maxAttempts) {
      task.status = "pending";
      batch.nextDueAt = Date.now() + 3000;
    } else {
      task.status = "failed";
      task.finishedAt = Date.now();
      batch.nextDueAt = Date.now() + batch.config.intervalSeconds * 1000;
    }
    latest.worker.phase = "waiting";
    latest.worker.message = task.error;
    return false;
  });
  if (attention) {
    await alertAttention(batchId);
    return;
  }
  const latest = await Store.loadState();
  const batch = Store.getBatch(latest, batchId);
  if (batch?.status === "running") scheduleQueue(Math.max(0, (batch.nextDueAt || Date.now()) - Date.now()));
}

/* ---------- 验证完成后自动继续 ---------- */

let watching = false;
async function watchAttention() {
  if (watching) return;
  watching = true;
  let clearStreak = 0;
  try {
    for (let round = 0; round < 2400; round += 1) {
      await sleep(3000);
      const state = await Store.loadState();
      const batch = activeBatch(state);
      if (!batch || batch.status !== "paused" || !batch.needsAttention) return;
      if (!state.settings.autoResume || batch.autoResumeBlocked || !state.worker.tabId) return;
      const check = await chrome.tabs.sendMessage(state.worker.tabId, { type: "CHECK_PAGE" }).catch(() => null);
      const clear = Boolean(check?.ok && !check.human && !check.busy
        && (batch.attentionType !== "AUTH_REQUIRED" || (check.composer && !check.login)));
      clearStreak = clear ? clearStreak + 1 : 0;
      if (clearStreak >= 2) {
        await mutate((latest) => {
          const current = Store.getBatch(latest, batch.id);
          if (!current) return;
          current.lastAutoResumeAt = Date.now();
          appendLog(current, batch.attentionType === "AUTH_REQUIRED" ? "检测到已登录，自动继续" : "检测到验证已完成，自动继续", "info", "auto_resumed");
        });
        await activateBatch(batch.id);
        const after = await Store.loadState();
        if (after.worker.windowId) await chrome.windows.update(after.worker.windowId, { state: "minimized", focused: false }).catch(() => {});
        return;
      }
    }
  } catch {
  } finally {
    watching = false;
  }
}

/* ---------- 调度 ---------- */

async function finishActiveBatch(batchId) {
  const finished = await mutate((latest) => {
    const current = Store.getBatch(latest, batchId);
    if (!current || current.status !== "running" || latest.activeBatchId !== batchId) return null;
    if (current.tasks.some((task) => ["pending", "running"].includes(task.status))) return null;
    current.status = "completed";
    current.pauseRequested = false;
    current.finishedAt = Date.now();
    current.updatedAt = Date.now();
    appendLog(current, "全部题目处理完毕", "info", "completed");
    if (latest.activeBatchId === batchId) latest.activeBatchId = null;
    latest.worker.phase = "idle";
    latest.worker.message = "";
    return current;
  });
  if (!finished) return;
  Projects.schedule(finished.projectId);
  const next = await startNextQueued();
  if (!next) {
    const latest = await Store.loadState();
    if (!isLive(activeBatch(latest))) await closeWorker();
  }
  await alertDone(finished, next);
}

let pumpAgain = false;
async function pumpQueue() {
  if (pumping) {
    pumpAgain = true;
    return;
  }
  pumping = true;
  pumpAgain = false;
  let batchId = "";
  let taskId = "";
  let followUp = null;
  try {
    const state = await Store.loadState();
    updateBadge(state);
    const batch = activeBatch(state);
    if (!isLive(batch)) {
      if (state.queue.length) followUp = () => startNextQueued();
      return;
    }
    if (batch.status === "paused") {
      if (batch.needsAttention) watchAttention();
      return;
    }
    if (batch.nextDueAt && Date.now() < batch.nextDueAt) {
      scheduleQueue(batch.nextDueAt - Date.now());
      return;
    }
    const running = batch.tasks.find((task) => task.status === "running");
    if (batch.pauseRequested && !running) return;
    const task = running || batch.tasks.find((item) => item.status === "pending");
    if (!task) {
      followUp = () => finishActiveBatch(batch.id);
      return;
    }
    batchId = batch.id;
    taskId = task.id;
    const recovering = task.status === "running";
    if (recovering && dispatchedTasks.has(task.id)) {
      const lastProgress = task.lastProgressAt || task.startedAt || Date.now();
      const staleLimit = batch.config.timeoutSeconds * 1000 + 90000;
      if (Date.now() - lastProgress < staleLimit) return;
      const error = new Error("采集页面跳转或重建后长时间没有返回结果");
      error.code = "PAGE_DISCONNECTED";
      await failTask(batchId, taskId, error);
      return;
    }
    await mutate((latest) => {
      const currentBatch = Store.getBatch(latest, batchId);
      const currentTask = Store.getTask(currentBatch, taskId);
      if (!currentTask) return;
      currentBatch.status = "running";
      currentBatch.nextDueAt = 0;
      currentBatch.updatedAt = Date.now();
      currentTask.status = "running";
      currentTask.phase = recovering ? "recovering" : "preparing";
      currentTask.lastProgressAt = Date.now();
      currentTask.error = "";
      if (!recovering) {
        currentTask.attempts += 1;
        currentTask.startedAt = Date.now();
      }
      latest.worker.phase = currentTask.phase;
      latest.worker.message = currentTask.keyword;
      appendLog(currentBatch, `${recovering ? "恢复" : "开始"}第 ${currentTask.index + 1} 题：${currentTask.keyword}`, "info", currentTask.phase, currentTask.id);
    });

    const currentState = await Store.loadState();
    const tabId = currentState.worker.tabId || await ensureWorker();
    const resume = Boolean(task.promptSent);
    await prepareTaskPage(tabId, !resume);
    const acceptance = await chrome.tabs.sendMessage(tabId, {
      type: "COLLECT_TASK",
      task: { ...task, batchId: batch.id, resume, timeoutSeconds: batch.config.timeoutSeconds },
    });
    if (!acceptance?.ok || !acceptance.accepted) {
      const error = new Error(acceptance?.error?.message || "采集脚本没有确认接收任务");
      error.code = acceptance?.error?.code || "TASK_NOT_ACCEPTED";
      throw error;
    }
    dispatchedTasks.add(taskId);
    await mutate((latest) => {
      const currentBatch = Store.getBatch(latest, batchId);
      const currentTask = Store.getTask(currentBatch, taskId);
      if (!currentTask || currentTask.status !== "running") return;
      currentTask.lastProgressAt = Date.now();
      appendLog(currentBatch, `第 ${currentTask.index + 1} 题已由采集脚本接收，等待结果`, "info", "task_dispatched", taskId);
    });
  } catch (error) {
    if (batchId && taskId) await failTask(batchId, taskId, error);
  } finally {
    pumping = false;
    // 放在 finally 里：try 中途 return 时也要执行收尾（结束任务、接续队列）
    if (followUp) await followUp().catch(() => {});
    if (pumpAgain) {
      pumpAgain = false;
      scheduleQueue(0);
    }
  }
}

/* ---------- 事件 ---------- */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === "offscreen") return false;
  if (message?.type === "TASK_PROGRESS") {
    mutate((state) => {
      const batch = activeBatch(state);
      const task = batch?.tasks.find((item) => item.id === message.taskId && item.status === "running");
      if (!task) return;
      task.phase = message.phase || task.phase;
      task.lastProgressAt = Date.now();
      if (message.promptSent) task.promptSent = true;
      state.worker.phase = task.phase;
      state.worker.message = message.message || state.worker.message;
      appendLog(batch, message.message || message.phase, message.level || "info", task.phase, task.id);
    }).then(() => sendResponse({ ok: true })).catch((error) => {
      sendResponse({ ok: false, error: error.message || String(error) });
    });
    return true;
  }
  if (message?.type === "TASK_RESULT") {
    completeTask(message.batchId, message.taskId, message.result || {}).then(() => sendResponse({ ok: true })).catch((error) => {
      sendResponse({ ok: false, error: error.message || String(error) });
    });
    return true;
  }
  if (message?.type === "TASK_ERROR") {
    const error = new Error(message.error?.message || "采集失败");
    error.code = message.error?.code || "COLLECT_FAILED";
    failTask(message.batchId, message.taskId, error).then(() => sendResponse({ ok: true })).catch((failure) => {
      sendResponse({ ok: false, error: failure.message || String(failure) });
    });
    return true;
  }
  if (message?.type === "CONTENT_READY") {
    sendResponse({ ok: true });
    return false;
  }
  if (!message?.type) return false;
  handleCommand(message).then((result) => sendResponse({ ok: true, result })).catch((error) => {
    sendResponse({ ok: false, error: error.message || String(error) });
  });
  return true;
});

async function openDashboard(batchId = "") {
  const base = chrome.runtime.getURL("dashboard.html");
  const tabs = await chrome.tabs.query({ url: `${base}*` });
  const state = batchId ? await Store.loadState() : null;
  const batch = state ? Store.getBatch(state, batchId) : null;
  const url = batch?.projectId ? `${base}#project=${encodeURIComponent(batch.projectId)}` : base;
  if (tabs[0]?.id) {
    await chrome.tabs.update(tabs[0].id, { active: true, url });
    if (tabs[0].windowId) await chrome.windows.update(tabs[0].windowId, { focused: true }).catch(() => {});
  } else {
    await chrome.tabs.create({ url });
  }
}

chrome.notifications.onClicked.addListener((id) => {
  chrome.notifications.clear(id).catch(() => {});
  if (id.startsWith("attention:")) {
    ensureWorker(true).catch(() => {});
  } else if (id.startsWith("done:")) {
    openDashboard(id.slice(5)).catch(() => {});
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === QUEUE_ALARM || alarm.name === WATCHDOG_ALARM) pumpQueue();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  mutate((state) => {
    if (state.worker.tabId !== tabId) return;
    state.worker.tabId = null;
    state.worker.windowId = null;
    const batch = activeBatch(state);
    if (batch?.status === "running") {
      const task = batch.tasks.find((item) => item.status === "running");
      if (task) dispatchedTasks.delete(task.id);
      batch.error = "豆包采集小窗被关闭，正在重新打开并从当前题恢复";
      batch.nextDueAt = Date.now() + 1000;
    }
  }).then(() => scheduleQueue(1000)).catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  dispatchedTasks.clear();
  mutate((state) => {
    state.worker.tabId = null;
    state.worker.windowId = null;
    return state.projects;
  }).then((projects) => {
    Projects.scheduleAll(projects);
    scheduleQueue();
  }).catch(() => {});
});
chrome.runtime.onInstalled.addListener(() => {
  dispatchedTasks.clear();
  mutate((state) => {
    // 旧版本没有 queued 状态，pending 状态的批次统一视为排队中
    state.batches.forEach((batch) => {
      if (batch.status === "pending" && batch.id !== state.activeBatchId) {
        batch.status = "queued";
        if (!state.queue.includes(batch.id)) state.queue.push(batch.id);
      }
    });
    return state.projects;
  }).then((projects) => {
    Projects.scheduleAll(projects);
    scheduleQueue();
  }).catch(() => {});
});
chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 1 });
scheduleQueue(1000);
