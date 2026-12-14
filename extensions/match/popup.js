const $ = (id) => document.getElementById(id);
const COMPLETE_STATUSES = new Set(["completed", "complete", "success", "done"]);
const LIVE_STATUSES = new Set(["pending", "running", "processing", "matching", "created"]);
let state = { version: 1, jobs: [] };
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

function isComplete(job) {
  return COMPLETE_STATUSES.has(job?.status) || (Boolean(job?.finishedAt) && !LIVE_STATUSES.has(job?.status) && !["failed", "error", "cancelled", "canceled"].includes(job?.status));
}

function isLive(job) {
  return LIVE_STATUSES.has(job?.status);
}

function statsFor(job) {
  const articles = Array.isArray(job?.articles) ? job.articles : [];
  const stats = job?.stats || {};
  const articleCount = stats.articleCount ?? articles.length;
  const citedCount = stats.citedCount ?? articles.filter((article) => article.isCited).length;
  return {
    articleCount,
    citedCount,
    uncitedCount: stats.uncitedCount ?? Math.max(0, articleCount - citedCount),
    sourceBatchCount: stats.sourceBatchCount ?? job?.sourceBatches?.length ?? 0,
    referenceCount: stats.referenceCount ?? articles.reduce((sum, article) => sum + (article.evidence?.length || 0), 0),
  };
}

function progressPercent(job) {
  if (isComplete(job)) return 100;
  if (typeof job?.progress === "object" && job.progress) {
    const percent = Number(job.progress.percent);
    if (Number.isFinite(percent)) return Math.max(0, Math.min(100, percent));
    const completed = Number(job.progress.completed ?? job.progress.current ?? job.progress.used ?? 0);
    const total = Number(job.progress.total ?? job?.stats?.totalTasks ?? 0);
    return total > 0 ? Math.max(0, Math.min(100, (completed / total) * 100)) : 0;
  }
  const value = Number(job?.progress);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value >= 0 && value <= 1 ? value * 100 : value));
}

function shortDate(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "时间未知";
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function recentJob() {
  const jobs = [...(state.jobs || [])].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  return jobs.find(isLive) || jobs.find(isComplete) || jobs[0] || null;
}

function setConnection(result) {
  const connected = Boolean(result?.connected);
  const node = $("worker-state");
  node.className = `worker-state ${connected ? "on" : "warn"}`;
  node.querySelector("span").textContent = connected ? "采集插件已连接" : "采集插件未连接";
  node.title = result?.message || (connected ? "连接正常" : "请检查采集扩展");
}

function render() {
  const job = recentJob();
  $("p-empty").classList.toggle("hidden", Boolean(job));
  $("p-live").classList.toggle("hidden", !job);
  if (!job) return;
  const stats = statsFor(job);
  const live = isLive(job);
  const complete = isComplete(job);
  $("p-cited").textContent = stats.citedCount;
  $("p-total").textContent = `/ ${stats.articleCount}`;
  $("p-title").textContent = job.name || "未命名匹配";
  $("p-title").title = job.name || "未命名匹配";
  $("p-status").className = `p-status ${complete ? "done" : ["failed", "error"].includes(job.status) ? "failed" : ""}`;
  $("p-status").textContent = live ? `正在匹配 · ${Math.round(progressPercent(job))}%` : complete ? "最近完成的匹配" : job.status === "cancelled" || job.status === "canceled" ? "匹配已取消" : "匹配未完成";
  $("p-meta").textContent = `${shortDate(job.createdAt)} 创建 · ${job.fileName || "文章表格"}`;
  $("p-stats").textContent = `未引用 ${stats.uncitedCount} 篇 · 来源批次 ${stats.sourceBatchCount} 个 · 参考链接 ${stats.referenceCount} 条`;
  $("p-bar").classList.toggle("hidden", !live);
  $("p-bar-fill").style.width = `${progressPercent(job)}%`;
}

async function load() {
  const [stateResult, collectorResult] = await Promise.allSettled([send("GET_STATE"), send("CHECK_COLLECTOR")]);
  if (stateResult.status === "fulfilled") {
    state = stateResult.value && Array.isArray(stateResult.value.jobs) ? stateResult.value : { version: 1, jobs: [] };
    $("p-error").classList.add("hidden");
    render();
  } else {
    $("p-error").textContent = errorMessage(stateResult.reason, "读取匹配任务失败");
    $("p-error").classList.remove("hidden");
  }
  setConnection(collectorResult.status === "fulfilled"
    ? collectorResult.value
    : { connected: false, message: errorMessage(collectorResult.reason, "无法连接采集插件") });
}

async function openDashboard(hash = "") {
  const base = chrome.runtime.getURL("dashboard.html");
  const url = `${base}${hash}`;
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

$("p-new").addEventListener("click", () => openDashboard("#new"));
$("p-open").addEventListener("click", () => openDashboard());
chrome.storage.onChanged.addListener(() => {
  clearTimeout(loadTimer);
  loadTimer = setTimeout(load, 60);
});
load();
