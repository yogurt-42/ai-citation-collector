const $ = (id) => document.getElementById(id);

const COMPLETE_STATUSES = new Set(["completed", "complete", "success", "done"]);
const LIVE_STATUSES = new Set(["pending", "running", "processing", "matching", "created"]);
const FAILED_STATUSES = new Set(["failed", "error", "cancelled", "canceled"]);
const PHASE_NAMES = {
  pending: "等待开始",
  connecting: "连接采集插件",
  reading: "读取来源批次",
  importing: "读取文章",
  preparing: "准备匹配",
  matching: "匹配文章",
  comparing: "比对链接",
  resolving: "解析短链接",
  resolving_short_links: "解析短链接",
  aggregating: "汇总结果",
  finalizing: "整理结果",
  completed: "已完成",
};

let state = { version: 1, jobs: [] };
let collector = null;
let sourceBatches = [];
let selectedBatchIds = new Set();
let imported = null;
let importSerial = 0;
let importing = false;
let submitting = false;
let exporting = false;
let pendingCreation = null;
let selectedId = new URLSearchParams(location.search).get("job") || localStorage.getItem("citationMatchSelectedJob") || "";
let filter = "all";
let detailArticleIndex = null;
let toastTimer = null;
let loadSerial = 0;
let storageTimer = null;

function errorMessage(error, fallback = "操作失败") {
  if (typeof error === "string") return error;
  return error?.message || fallback;
}

async function send(type, payload = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...payload });
  if (!response?.ok) throw new Error(errorMessage(response?.error));
  return response.result;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function button(label, className, onClick, extra = {}) {
  return el("button", { className, onClick, ...extra }, label);
}

function toast(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = errorMessage(message, "操作失败");
  $("toast").classList.remove("hidden");
  toastTimer = setTimeout(() => $("toast").classList.add("hidden"), 3200);
}

function shortDate(value) {
  if (!value) return "时间未知";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间未知";
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function fullDate(value) {
  if (!value) return "时间未知";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("zh-CN", { hour12: false });
}

function safeUrl(value) {
  if (!value) return "";
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function externalLink(label, value) {
  const href = safeUrl(value);
  if (!href) return el("span", { className: "muted" }, "链接不可用");
  return el("a", { href, target: "_blank", rel: "noreferrer", title: href }, label);
}

function sortedJobs() {
  return [...(state.jobs || [])].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
}

function selectedJob() {
  return state.jobs?.find((job) => job.id === selectedId) || null;
}

function isComplete(job) {
  return COMPLETE_STATUSES.has(job?.status) || (Boolean(job?.finishedAt) && !FAILED_STATUSES.has(job?.status) && !LIVE_STATUSES.has(job?.status));
}

function isLive(job) {
  return LIVE_STATUSES.has(job?.status);
}

function isFailed(job) {
  return FAILED_STATUSES.has(job?.status);
}

function jobStats(job) {
  const articles = Array.isArray(job?.articles) ? job.articles : [];
  const stats = job?.stats || {};
  const articleCount = stats.articleCount ?? articles.length;
  const citedCount = stats.citedCount ?? articles.filter((article) => article.isCited).length;
  const referenceCount = stats.referenceCount ?? articles.reduce((sum, article) => sum + (article.evidence?.length || 0), 0);
  return {
    articleCount,
    citedCount,
    uncitedCount: stats.uncitedCount ?? Math.max(0, articleCount - citedCount),
    sourceBatchCount: stats.sourceBatchCount ?? job?.sourceBatches?.length ?? 0,
    referenceCount,
    uniqueLinkCount: stats.uniqueLinkCount ?? 0,
    shortLinkFailureCount: stats.shortLinkFailureCount ?? 0,
    totalTasks: stats.totalTasks ?? 0,
    usedTasks: stats.usedTasks ?? 0,
    skippedTasks: stats.skippedTasks ?? 0,
  };
}

function progressPercent(job) {
  if (isComplete(job)) return 100;
  const progress = job?.progress;
  if (typeof progress === "object" && progress) {
    const percent = Number(progress.percent);
    if (Number.isFinite(percent)) return Math.max(0, Math.min(100, percent));
    const completed = Number(progress.completed ?? progress.current ?? progress.used ?? 0);
    const total = Number(progress.total ?? jobStats(job).totalTasks);
    return total > 0 ? Math.max(0, Math.min(100, (completed / total) * 100)) : 0;
  }
  const value = Number(progress);
  if (!Number.isFinite(value)) return 0;
  const percent = value >= 0 && value <= 1 ? value * 100 : value;
  return Math.max(0, Math.min(100, percent));
}

function progressText(job) {
  const progress = job?.progress;
  if (typeof progress === "object" && progress) {
    if (progress.message) return String(progress.message);
    const completed = Number(progress.completed ?? progress.current ?? progress.used ?? 0);
    const total = Number(progress.total ?? jobStats(job).totalTasks);
    if (total > 0) return `${completed} / ${total} 项已处理`;
  }
  return `${Math.round(progressPercent(job))}%`;
}

function phaseText(job) {
  if (isComplete(job)) return "匹配完成";
  if (isFailed(job)) return "匹配未完成";
  return PHASE_NAMES[String(job?.phase || "").toLowerCase()] || "正在匹配";
}

function statusText(job) {
  if (isComplete(job)) return "已完成";
  if (job?.status === "cancelled" || job?.status === "canceled") return "已取消";
  if (isFailed(job)) return "失败";
  if (isLive(job)) return "匹配中";
  return "等待处理";
}

function select(id) {
  selectedId = id || "";
  if (selectedId) localStorage.setItem("citationMatchSelectedJob", selectedId);
  else localStorage.removeItem("citationMatchSelectedJob");
  if ($("article-dialog").open) $("article-dialog").close();
  render();
}

function setCollectorState(result) {
  collector = result || { connected: false, message: "采集插件未连接" };
  const connected = Boolean(collector.connected);
  const header = $("worker-state");
  header.className = `worker-state ${connected ? "on" : "warn"}`;
  header.querySelector("span").textContent = connected ? "采集插件已连接" : "采集插件未连接";
  header.title = collector.message || (connected ? "采集插件连接正常" : "请打开采集扩展并确认它已启用");
  const card = $("collector-state");
  card.className = `collector-card ${connected ? "on" : "warn"}`;
  card.querySelector("span").textContent = collector.message || (connected ? "连接正常，可以读取已完成批次" : "未连接，请确认采集扩展已安装并启用");
}

async function refreshCollector() {
  const header = $("worker-state");
  header.className = "worker-state";
  header.querySelector("span").textContent = "正在检查采集插件";
  $("collector-state").className = "collector-card";
  $("collector-state").querySelector("span").textContent = "正在检查连接状态";
  try {
    setCollectorState(await send("CHECK_COLLECTOR"));
    return collector;
  } catch (error) {
    setCollectorState({ connected: false, message: errorMessage(error, "无法连接采集插件") });
    return collector;
  }
}

function renderSide() {
  const jobs = sortedJobs();
  $("history-count").textContent = jobs.length || "";
  const list = $("history-list");
  list.replaceChildren();
  if (!jobs.length) {
    list.append(el("div", { className: "side-empty" }, "完成任务后会保存在这里"));
    return;
  }
  for (const job of jobs) {
    const stats = jobStats(job);
    const remove = button("×", "remove", (event) => {
      event.stopPropagation();
      deleteJob(job);
    }, { title: "删除匹配结果", "aria-label": `删除${job.name || "匹配任务"}` });
    const meta = el("div", { className: "m" },
      el("span", { className: isFailed(job) ? "bad" : "ok" }, `${stats.citedCount}/${stats.articleCount}`),
      `${shortDate(job.createdAt)}${isLive(job) ? " · 匹配中" : ""}`);
    const mini = isLive(job)
      ? el("div", { className: "mini" }, el("i", { style: `width:${progressPercent(job)}%` }))
      : null;
    const item = el("div", {
      className: `side-item ${isLive(job) ? "running" : ""} ${job.id === selectedId ? "selected" : ""}`,
      role: "button",
      tabindex: "0",
      title: job.name || "匹配任务",
      onClick: () => select(job.id),
      onKeydown: (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          select(job.id);
        }
      },
    }, el("div", { className: "body" }, el("div", { className: "t clamp" }, job.name || "未命名匹配"), mini, meta), el("div", { className: "tail" }, remove));
    list.append(item);
  }
}

function renderBanner(job) {
  const warnings = Array.isArray(job.warnings) ? job.warnings.filter(Boolean) : [];
  const stats = jobStats(job);
  if (stats.shortLinkFailureCount && !warnings.some((warning) => String(warning).includes("短链"))) {
    warnings.push(`${stats.shortLinkFailureCount} 个短链接解析失败，相关证据可能不完整`);
  }
  const banner = $("banner");
  if (job.error) {
    banner.className = "banner";
    $("banner-title").textContent = isFailed(job) ? "匹配失败" : "匹配过程中出现错误";
    $("banner-text").textContent = [job.error, ...warnings].join("\n");
  } else if (warnings.length) {
    banner.className = "banner";
    $("banner-title").textContent = "结果包含警告";
    $("banner-text").textContent = warnings.join("\n");
  } else {
    banner.className = "banner hidden";
    $("banner-title").textContent = "";
    $("banner-text").textContent = "";
  }
}

function renderSources(job) {
  const batches = Array.isArray(job.sourceBatches) ? job.sourceBatches : [];
  const stats = jobStats(job);
  $("task-summary").textContent = stats.totalTasks
    ? `共 ${stats.totalTasks} 题，使用 ${stats.usedTasks} 题，跳过 ${stats.skippedTasks} 题；${stats.uniqueLinkCount} 个不同链接`
    : `${stats.uniqueLinkCount} 个不同链接`;
  const list = $("source-list");
  list.replaceChildren();
  batches.forEach((batch, index) => {
    const title = batch.title || batch.name || batch.id || `来源批次 ${index + 1}`;
    const total = batch.total ?? 0;
    const successful = batch.successful ?? 0;
    const failed = batch.failed ?? 0;
    list.append(el("div", { className: "batch-summary" },
      el("div", {}, el("span", { className: "order" }, String(index + 1).padStart(2, "0")), el("span", { className: "name" }, title)),
      el("span", { className: "meta" }, `${total} 题 · 成功 ${successful} · 失败 ${failed}`)));
  });
  if (!batches.length) list.append(el("div", { className: "empty-detail" }, "暂无来源批次信息"));
}

function renderTabs(job) {
  const articles = isComplete(job) && Array.isArray(job.articles) ? job.articles : [];
  const cited = articles.filter((article) => article.isCited).length;
  const tabs = [["all", "全部", articles.length], ["cited", "已被引用", cited], ["uncited", "未被引用", articles.length - cited]];
  $("tabs").replaceChildren(...tabs.map(([key, label, count]) => {
    const tab = button(label, `tab ${filter === key ? "on" : ""}`, () => {
      filter = key;
      renderTabs(job);
      renderRows(job);
    });
    tab.append(el("b", {}, count));
    return tab;
  }));
}

function openDetail(index) {
  const job = selectedJob();
  if (!job?.articles?.[index]) return;
  detailArticleIndex = index;
  fillDetail(job.articles[index]);
  if (!$("article-dialog").open) $("article-dialog").showModal();
}

function renderRows(job) {
  const query = $("search").value.trim().toLocaleLowerCase();
  const articles = isComplete(job) && Array.isArray(job.articles) ? job.articles : [];
  const rows = articles.map((article, index) => ({ article, index })).filter(({ article }) => {
    if (filter === "cited" && !article.isCited) return false;
    if (filter === "uncited" && article.isCited) return false;
    if (!query) return true;
    const keywords = (article.keywords || []).map((keyword) => keyword.keyword).join("\n");
    return `${article.articleId || ""}\n${article.title || ""}\n${keywords}`.toLocaleLowerCase().includes(query);
  });
  const body = $("rows");
  body.replaceChildren();
  for (const { article, index } of rows) {
    const keywords = (article.keywords || []).map((keyword) => `${keyword.keyword || "未命名关键词"} × ${keyword.count ?? 0}`).join("、");
    const status = article.isCited ? "已被引用" : "未被引用";
    const count = article.citationCount ?? article.evidence?.length ?? 0;
    const row = el("tr", {
      tabindex: "0",
      onClick: () => openDetail(index),
      onKeydown: (event) => {
        if (event.key === "Enter") openDetail(index);
      },
    },
    el("td", { className: "article-cell" }, el("div", { className: "article-title" }, article.title || "未命名文章"), el("span", { className: "article-id" }, `文章ID：${article.articleId || "（空）"}`)),
    el("td", { className: `status-cell ${article.isCited ? "cited" : "uncited"}` }, el("span", { className: "dot" }), status),
    el("td", { className: "count-cell" }, `${count} 次`),
    el("td", { className: "keyword-cell", title: keywords || "无命中关键词" }, keywords || "—"),
    el("td", { className: "view-cell" }, "查看"));
    body.append(row);
  }
  if (!rows.length) {
    const message = query ? "没有搜到相关文章" : articles.length ? "这一栏暂时没有文章" : isLive(job) ? "正在生成文章匹配结果" : "没有文章结果";
    body.append(el("tr", { className: "empty-row" }, el("td", { colspan: "5" }, message)));
  }
}

function render() {
  const jobs = sortedJobs();
  if (!jobs.some((job) => job.id === selectedId)) selectedId = jobs[0]?.id || "";
  const job = selectedJob();
  renderSide();

  $("new-task").disabled = Boolean(pendingCreation);
  $("empty-new").disabled = Boolean(pendingCreation);
  $("pending-banner").classList.toggle("hidden", !pendingCreation);
  if (pendingCreation) {
    $("pending-title").textContent = `正在创建「${pendingCreation.name}」`;
    $("pending-text").textContent = "请求正在后台执行，任务进度会通过实时状态更新；可查看其他历史任务，请保持浏览器运行。";
  }

  $("empty").classList.toggle("hidden", Boolean(job));
  $("view").classList.toggle("hidden", !job);
  if (!job) {
    $("empty-title").textContent = pendingCreation ? "正在创建匹配任务" : "还没有匹配任务";
    $("empty-text").textContent = pendingCreation
      ? "文章和来源批次已提交，新任务出现后会自动选中。你也可以继续在左侧查看其他任务。"
      : "导入文章表格，再选择采集扩展中已完成的批次，即可检查文章是否出现在豆包回答的参考资料中。";
    return;
  }

  const stats = jobStats(job);
  $("title").textContent = job.name || "未命名匹配";
  $("title").title = job.name || "未命名匹配";
  const meta = [statusText(job), `${shortDate(job.createdAt)} 创建`, job.fileName || "文章表格"];
  if (job.finishedAt) meta.push(`${shortDate(job.finishedAt)} 完成`);
  $("meta").replaceChildren(...meta.map((text) => el("span", {}, text)));
  $("export-job").disabled = !isComplete(job) || exporting;
  $("export-job").textContent = exporting ? "正在导出" : "导出 Excel";
  $("cited-num").textContent = stats.citedCount;
  $("article-num").textContent = `/ ${stats.articleCount}`;
  $("kv-uncited").textContent = stats.uncitedCount;
  $("kv-uncited").className = stats.uncitedCount ? "red" : "";
  $("kv-batches").textContent = stats.sourceBatchCount;
  $("kv-links").textContent = stats.referenceCount;
  $("kv-links").title = `${stats.uniqueLinkCount} 个不同链接`;
  renderBanner(job);
  renderSources(job);

  const showProgress = !isComplete(job) || isLive(job);
  $("progress-wrap").classList.toggle("hidden", !showProgress);
  $("progress-fill").style.width = `${progressPercent(job)}%`;
  $("phase-label").textContent = phaseText(job);
  $("progress-label").textContent = isFailed(job) ? statusText(job) : progressText(job);
  renderTabs(job);
  renderRows(job);
  if (detailArticleIndex != null && $("article-dialog").open) {
    const article = job.articles?.[detailArticleIndex];
    if (article) fillDetail(article);
    else $("article-dialog").close();
  }
}

function evidenceMeta(evidence) {
  const parts = [evidence.batchName || evidence.batchId || "未知批次"];
  if (evidence.taskIndex != null && Number.isFinite(Number(evidence.taskIndex))) parts.push(`第 ${Number(evidence.taskIndex) + 1} 题`);
  if (evidence.taskId) parts.push(`题 ID：${evidence.taskId}`);
  if (evidence.keyword) parts.push(`关键词：${evidence.keyword}`);
  if (evidence.platform) parts.push(`平台：${evidence.platform}`);
  if (evidence.collectedAt) parts.push(`采集于 ${fullDate(evidence.collectedAt)}`);
  return parts.join(" · ");
}

function evidenceLinks(evidence) {
  return el("div", { className: "evidence-links" },
    evidence.url ? externalLink("打开命中链接", evidence.url) : null,
    evidence.conversationUrl ? externalLink("打开原豆包对话", evidence.conversationUrl) : null);
}

function fillDetail(article) {
  $("detail-title").textContent = article.title || "未命名文章";
  $("detail-meta").textContent = `文章ID：${article.articleId || "（空）"} · 发布时间：${article.publishedAt || "未填写"} · ${article.isCited ? "已被引用" : "未被引用"} · 累计 ${article.citationCount ?? article.evidence?.length ?? 0} 次`;
  const publish = $("detail-publish");
  publish.replaceChildren(externalLink(article.publishUrl || "打开发布链接", article.publishUrl));

  const evidence = Array.isArray(article.evidence) ? article.evidence : [];
  const first = article.firstEvidence || evidence[0];
  const firstBox = $("detail-first");
  firstBox.replaceChildren();
  if (first) {
    firstBox.append(
      el("div", { className: "hit-title" }, first.title || first.url || "命中参考资料"),
      el("div", { className: "hit-meta" }, evidenceMeta(first)),
      evidenceLinks(first),
    );
  } else {
    firstBox.append(el("span", { className: "muted" }, "未命中任何参考资料"));
  }

  const keywords = Array.isArray(article.keywords) ? article.keywords : [];
  $("keyword-count").textContent = `${keywords.length} 个`;
  const keywordBox = $("detail-keywords");
  keywordBox.replaceChildren();
  keywords.forEach((keyword) => keywordBox.append(el("span", { className: "keyword-stat" }, keyword.keyword || "未命名关键词", el("b", {}, `${keyword.count ?? 0} 次`))));
  if (!keywords.length) keywordBox.append(el("span", { className: "empty-detail" }, "无命中关键词"));

  $("evidence-count").textContent = `${evidence.length} 条`;
  const evidenceBox = $("detail-evidence");
  evidenceBox.replaceChildren();
  evidence.forEach((item, index) => {
    evidenceBox.append(el("article", { className: "evidence" },
      el("div", { className: "e-head" }, el("span", { className: "e-index" }, String(index + 1).padStart(2, "0")), el("div", { className: "e-title" }, item.title || item.url || "参考资料")),
      el("div", { className: "e-meta" }, evidenceMeta(item)),
      evidenceLinks(item)));
  });
  if (!evidence.length) evidenceBox.append(el("div", { className: "empty-detail" }, "这篇文章没有引用证据"));
}

async function deleteJob(job) {
  if (!job || submitting) return;
  if (!confirm(`删除「${job.name || "未命名匹配"}」的匹配结果？\n\n仅删除此匹配任务，不会删除采集扩展中的批次和采集数据。删除后无法恢复。`)) return;
  try {
    await send("DELETE_MATCH", { jobId: job.id });
    if (selectedId === job.id) {
      selectedId = "";
      localStorage.removeItem("citationMatchSelectedJob");
    }
    toast("匹配结果已删除，采集数据未改动");
    await load();
  } catch (error) {
    toast(errorMessage(error));
  }
}

async function exportSelectedJob() {
  const job = selectedJob();
  if (!job || !isComplete(job) || exporting) return;
  exporting = true;
  render();
  try {
    await globalThis.CitationExporter.exportJob(job);
    toast("Excel 已提交下载");
  } catch (error) {
    toast(`导出失败：${errorMessage(error)}`);
  } finally {
    exporting = false;
    render();
  }
}

function batchTitle(batch) {
  return batch.title || batch.name || batch.id || "未命名批次";
}

function selectableBatch(batch) {
  return !batch.status || COMPLETE_STATUSES.has(batch.status) || batch.status === "partial";
}

function filteredSourceBatches() {
  const query = $("batch-search").value.trim().toLocaleLowerCase();
  if (!query) return sourceBatches;
  return sourceBatches.filter((batch) => `${batchTitle(batch)}\n${batch.name || ""}\n${batch.id || ""}`.toLocaleLowerCase().includes(query));
}

function updateBatchSelection() {
  const visible = filteredSourceBatches();
  const selectedVisible = visible.filter((batch) => selectedBatchIds.has(batch.id)).length;
  $("selected-count").textContent = `已选 ${selectedBatchIds.size} 个`;
  $("select-all").checked = visible.length > 0 && selectedVisible === visible.length;
  $("select-all").indeterminate = selectedVisible > 0 && selectedVisible < visible.length;
  updateNewForm();
}

function renderBatchList() {
  const visible = filteredSourceBatches();
  const list = $("batch-list");
  list.replaceChildren();
  visible.forEach((batch) => {
    const checkbox = el("input", { type: "checkbox", checked: selectedBatchIds.has(batch.id), "aria-label": `选择${batchTitle(batch)}` });
    checkbox.checked = selectedBatchIds.has(batch.id);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selectedBatchIds.add(batch.id);
      else selectedBatchIds.delete(batch.id);
      updateBatchSelection();
    });
    list.append(el("label", { className: "check-row" }, checkbox, el("div", { className: "body" },
      el("div", { className: "t" }, batchTitle(batch)),
      el("div", { className: "m" }, `${batch.total ?? 0} 题 · 成功 ${batch.successful ?? 0} · 失败 ${batch.failed ?? 0} · ${shortDate(batch.finishedAt || batch.updatedAt || batch.createdAt)}`))));
  });
  if (!visible.length) {
    list.append(el("div", { className: "side-empty" }, sourceBatches.length ? "没有搜到相关批次" : "暂无已完成批次，请先在采集扩展中完成采集"));
  }
  updateBatchSelection();
}

async function loadSourceBatches() {
  try {
    const result = await send("LIST_SOURCE_BATCHES");
    sourceBatches = (Array.isArray(result) ? result : []).filter(selectableBatch);
    const availableIds = new Set(sourceBatches.map((batch) => batch.id));
    selectedBatchIds = new Set([...selectedBatchIds].filter((id) => availableIds.has(id)));
    renderBatchList();
  } catch (error) {
    sourceBatches = [];
    renderBatchList();
    toast(`读取来源批次失败：${errorMessage(error)}`);
  }
}

function updateNewForm() {
  const hasArticles = Boolean(imported?.articles?.length);
  const hasBatches = selectedBatchIds.size > 0;
  $("submit-new").disabled = importing || submitting || !hasArticles || !hasBatches;
  if (importing) $("new-note").textContent = "正在读取文章表格";
  else if (!hasArticles && !hasBatches) $("new-note").textContent = "请选择文章表格和至少一个来源批次";
  else if (!hasArticles) $("new-note").textContent = "请先导入至少一篇发布成功的文章";
  else if (!hasBatches) $("new-note").textContent = "请至少选择一个来源批次";
  else $("new-note").textContent = `将匹配 ${imported.articles.length} 篇文章与 ${selectedBatchIds.size} 个来源批次`;
}

async function handleFile() {
  const file = $("article-file").files[0];
  const serial = ++importSerial;
  imported = null;
  if (!file) {
    $("file-label").textContent = "选择文章表格";
    $("import-summary").className = "countline empty";
    $("import-summary").textContent = "需包含文章ID、文章标题、发布状态、发布时间、发布链接五列表头";
    updateNewForm();
    return;
  }
  importing = true;
  $("file-label").textContent = file.name;
  $("import-summary").className = "countline empty";
  $("import-summary").textContent = "正在读取并校验文章表格…";
  updateNewForm();
  try {
    const result = await globalThis.ArticleImport.parseFile(file);
    if (serial !== importSerial) return;
    imported = result;
    $("import-summary").className = "countline";
    $("import-summary").textContent = `共 ${result.totalRows} 行，导入 ${result.articles.length} 篇发布成功文章，跳过 ${result.skippedCount} 行`;
  } catch (error) {
    if (serial !== importSerial) return;
    imported = null;
    $("import-summary").className = "countline error";
    $("import-summary").textContent = errorMessage(error, "文章表格读取失败");
    toast(errorMessage(error, "文章表格读取失败"));
  } finally {
    if (serial === importSerial) {
      importing = false;
      updateNewForm();
    }
  }
}

function resetNewForm() {
  importSerial += 1;
  importing = false;
  imported = null;
  selectedBatchIds = new Set();
  $("task-name").value = "";
  $("article-file").value = "";
  $("file-label").textContent = "选择文章表格";
  $("import-summary").className = "countline empty";
  $("import-summary").textContent = "需包含文章ID、文章标题、发布状态、发布时间、发布链接五列表头";
  $("batch-search").value = "";
  $("batch-list").replaceChildren(el("div", { className: "side-empty" }, "正在读取已完成批次"));
  updateNewForm();
}

function openNew() {
  if (pendingCreation) {
    toast("已有匹配任务正在创建，请等待任务出现在左侧");
    return;
  }
  resetNewForm();
  if (!$("new-dialog").open) $("new-dialog").showModal();
  refreshCollector();
  loadSourceBatches();
}

async function submitNew() {
  if (!imported?.articles?.length || !selectedBatchIds.size || importing || submitting) return;
  const chosenBatches = sourceBatches.filter((batch) => selectedBatchIds.has(batch.id));
  if (!chosenBatches.length) return;
  const fileName = imported.fileName;
  const name = $("task-name").value.trim() || fileName.replace(/\.[^.]+$/, "") || "文章引用匹配";
  const payload = { name, fileName, articles: imported.articles, sourceBatches: chosenBatches };
  const beforeIds = new Set((state.jobs || []).map((job) => job.id));
  submitting = true;
  pendingCreation = { name, fileName, beforeIds, startedAt: Date.now() };
  updateNewForm();
  $("new-dialog").close();
  render();

  try {
    const result = await send("CREATE_MATCH", payload);
    const jobId = result?.jobId;
    pendingCreation = null;
    if (jobId) {
      selectedId = jobId;
      localStorage.setItem("citationMatchSelectedJob", selectedId);
    }
    await load();
    const job = jobId ? state.jobs.find((item) => item.id === jobId) : selectedJob();
    toast(isComplete(job) ? "匹配已完成" : isFailed(job) ? "匹配未成功，请查看任务错误" : "匹配任务已创建，正在后台处理");
  } catch (error) {
    pendingCreation = null;
    toast(`创建匹配失败：${errorMessage(error)}`);
    render();
  } finally {
    submitting = false;
    updateNewForm();
  }
}

function selectCreatedJob() {
  if (!pendingCreation) return;
  const candidate = sortedJobs().find((job) => !pendingCreation.beforeIds.has(job.id)
    && job.name === pendingCreation.name
    && (!job.fileName || !pendingCreation.fileName || job.fileName === pendingCreation.fileName));
  if (candidate) {
    selectedId = candidate.id;
    localStorage.setItem("citationMatchSelectedJob", selectedId);
  }
}

async function load() {
  const serial = ++loadSerial;
  try {
    const result = await send("GET_STATE");
    if (serial !== loadSerial) return;
    state = result && Array.isArray(result.jobs) ? result : { version: 1, jobs: [] };
    selectCreatedJob();
    render();
  } catch (error) {
    if (serial === loadSerial) toast(errorMessage(error, "读取匹配任务失败"));
  }
}

document.querySelectorAll("[data-close]").forEach((node) => node.addEventListener("click", () => node.closest("dialog").close()));
document.querySelectorAll("dialog").forEach((dialog) => dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close();
}));
$("new-task").addEventListener("click", openNew);
$("empty-new").addEventListener("click", openNew);
$("article-file").addEventListener("change", handleFile);
$("submit-new").addEventListener("click", submitNew);
$("refresh-collector").addEventListener("click", refreshCollector);
$("refresh-collector-header").addEventListener("click", async () => {
  await refreshCollector();
  if ($("new-dialog").open) await loadSourceBatches();
});
$("batch-search").addEventListener("input", renderBatchList);
$("select-all").addEventListener("change", () => {
  const checked = $("select-all").checked;
  filteredSourceBatches().forEach((batch) => {
    if (checked) selectedBatchIds.add(batch.id);
    else selectedBatchIds.delete(batch.id);
  });
  renderBatchList();
});
$("search").addEventListener("input", () => {
  const job = selectedJob();
  if (job) renderRows(job);
});
$("delete-job").addEventListener("click", () => deleteJob(selectedJob()));
$("export-job").addEventListener("click", exportSelectedJob);
$("article-dialog").addEventListener("close", () => { detailArticleIndex = null; });

chrome.storage.onChanged.addListener(() => {
  clearTimeout(storageTimer);
  storageTimer = setTimeout(load, 40);
});

function handleHash() {
  if (location.hash !== "#new") return;
  history.replaceState(null, "", location.pathname);
  if (!$("new-dialog").open) openNew();
}
window.addEventListener("hashchange", handleHash);

Promise.all([load(), refreshCollector()]).then(handleHash);
