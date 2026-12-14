const $ = (id) => document.getElementById(id);
const FINISHED = new Set(["success", "partial", "failed", "cancelled"]);
let state = { version: 1, projects: [], batches: [], queue: [], activeBatchId: null, worker: {}, settings: {} };
let recent = null;
let busy = false;
let loadTimer = null;

function errorMessage(error, fallback = "操作失败") {
  if (typeof error === "string") return error;
  return error?.message || fallback;
}

async function send(type, payload = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...payload });
  if (!response?.ok) throw new Error(errorMessage(response?.error));
  return response.result;
}

function statsFor(project) {
  const articles = Array.isArray(project?.articles) ? project.articles : [];
  const stats = project?.stats || {};
  const articleCount = stats.articleCount ?? articles.length;
  const citedCount = stats.citedCount ?? articles.filter((article) => article.isCited).length;
  return {
    articleCount,
    citedCount,
    uncitedCount: stats.uncitedCount ?? Math.max(0, articleCount - citedCount),
    referenceCount: stats.referenceCount ?? articles.reduce((sum, article) => sum + (article.evidence?.length || 0), 0),
  };
}

function batchesFor(projectId) {
  return state.batches.filter((batch) => batch.projectId === projectId).sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
}

function shortDate(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "时间未知";
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function recentProject() {
  const projects = [...state.projects].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  const active = state.batches.find((batch) => batch.id === state.activeBatchId && ["running", "paused"].includes(batch.status));
  return projects.find((project) => project.id === active?.projectId) || projects[0] || null;
}

function progressFor(project) {
  const tasks = batchesFor(project.id).flatMap((batch) => Array.isArray(batch.tasks) ? batch.tasks : []);
  const finished = tasks.filter((task) => FINISHED.has(task.status)).length;
  return { total: tasks.length, finished, remaining: Math.max(0, tasks.length - finished) };
}

function statusFor(project) {
  const batches = batchesFor(project.id);
  const attention = batches.find((batch) => batch.needsAttention);
  if (attention) return attention.attentionType === "AUTH_REQUIRED" ? "等待登录豆包" : "等待安全验证";
  const active = batches.find((batch) => batch.id === state.activeBatchId);
  if (active?.status === "running") {
    const task = active.tasks?.find((item) => item.status === "running");
    return task ? `正在采集第 ${task.index + 1}/${active.tasks.length} 个关键词` : "正在自动采集";
  }
  if (active?.status === "paused") return "采集已暂停";
  const match = String(project.matchStatus?.status || project.matchStatus || "").toLowerCase();
  if (["pending", "created", "running", "processing", "matching", "updating", "resolving", "aggregating", "finalizing"].includes(match)) return "正在更新引用结果";
  if (project.matchError) return "引用结果更新失败";
  if (!batches.length) return "等待添加关键词";
  if (batches.some((batch) => batch.status === "queued")) return "等待自动开始";
  const failed = batches.some((batch) => batch.tasks?.some((task) => task.status === "failed"));
  return failed ? "有失败关键词，可一键重试" : "检测完成";
}

function render() {
  recent = recentProject();
  const active = state.batches.find((batch) => batch.id === state.activeBatchId && ["running", "paused"].includes(batch.status));
  const attention = state.batches.find((batch) => batch.needsAttention);
  const worker = $("worker-state");
  worker.className = `worker-state ${attention ? "warn" : active?.status === "running" ? "on" : ""}`;
  worker.querySelector("span").textContent = attention ? "需要处理" : active?.status === "running" ? "自动处理中" : active?.status === "paused" ? "已暂停" : "空闲";

  $("p-empty").classList.toggle("hidden", Boolean(recent));
  $("p-live").classList.toggle("hidden", !recent);
  $("p-new").disabled = !recent || busy;
  if (!recent) return;

  const stats = statsFor(recent);
  const progress = progressFor(recent);
  const status = statusFor(recent);
  $("p-cited").textContent = stats.citedCount;
  $("p-total").textContent = `/ ${stats.articleCount}`;
  $("p-title").textContent = recent.name || "未命名项目";
  $("p-title").title = recent.name || "未命名项目";
  $("p-status").textContent = status;
  $("p-status").className = `p-status ${recent.matchError || status.includes("失败") ? "failed" : status === "检测完成" ? "done" : ""}`;
  $("p-meta").textContent = `${shortDate(recent.createdAt)} 创建 · ${recent.fileName || "文章表格"}`;
  const queued = batchesFor(recent.id).filter((batch) => state.queue.includes(batch.id)).length;
  $("p-stats").textContent = `未引用 ${stats.uncitedCount} 篇 · 参考链接 ${stats.referenceCount} 条\n待处理 ${progress.remaining} 个关键词 · 等待开始 ${queued} 次`;
  $("p-stats").style.whiteSpace = "pre-line";
  const percent = progress.total ? Math.round(progress.finished / progress.total * 100) : 0;
  $("p-bar-fill").style.width = `${percent}%`;
  $("p-bar").setAttribute("aria-valuenow", String(percent));

  const currentAttention = attention && attention.projectId === recent.id ? attention : batchesFor(recent.id).find((batch) => batch.needsAttention);
  $("p-banner").classList.toggle("hidden", !currentAttention);
  if (currentAttention) {
    const auth = currentAttention.attentionType === "AUTH_REQUIRED";
    $("p-banner-title").textContent = auth ? "豆包需要登录" : "豆包要求安全验证";
    $("p-banner-text").textContent = auth ? "登录后就能继续自动采集。" : "在小窗完成滑块或验证码后继续。";
    $("p-verify").textContent = auth ? "去登录" : "去验证";
    $("p-resolved").textContent = auth ? "我已登录" : "我已完成验证";
    $("p-verify").onclick = () => action("OPEN_WORKER", {}, true);
    $("p-resolved").onclick = () => action("HUMAN_RESOLVED", { batchId: currentAttention.id });
  }
}

async function action(type, payload = {}, close = false) {
  if (busy) return;
  busy = true;
  $("p-error").classList.add("hidden");
  try {
    await send(type, payload);
    if (close) window.close();
    else await load();
  } catch (error) {
    $("p-error").textContent = errorMessage(error);
    $("p-error").classList.remove("hidden");
  } finally {
    busy = false;
    render();
  }
}

async function openDashboard(addKeywords = false) {
  const base = chrome.runtime.getURL("dashboard.html");
  const params = new URLSearchParams();
  if (recent) params.set("project", recent.id);
  if (addKeywords && recent) params.set("addKeywords", "1");
  if (!recent) params.set("create", "1");
  const url = `${base}#${params}`;
  try {
    const [tab] = await chrome.tabs.query({ url: `${base}*` });
    if (tab?.id) {
      await chrome.tabs.update(tab.id, { active: true, url });
      if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    } else {
      await chrome.tabs.create({ url });
    }
    window.close();
  } catch (error) {
    $("p-error").textContent = `无法打开工作台：${errorMessage(error)}`;
    $("p-error").classList.remove("hidden");
  }
}

async function load() {
  try {
    const result = await send("GET_STATE");
    state = {
      version: 1,
      ...result,
      projects: Array.isArray(result?.projects) ? result.projects : [],
      batches: Array.isArray(result?.batches) ? result.batches : [],
      queue: Array.isArray(result?.queue) ? result.queue : [],
      settings: result?.settings || {},
    };
    $("p-error").classList.add("hidden");
    render();
  } catch (error) {
    $("p-error").textContent = errorMessage(error, "读取项目失败");
    $("p-error").classList.remove("hidden");
  }
}

$("p-new").addEventListener("click", () => openDashboard(true));
$("p-open").addEventListener("click", () => openDashboard(false));
chrome.storage.onChanged.addListener(() => {
  clearTimeout(loadTimer);
  loadTimer = setTimeout(load, 60);
});
load();
