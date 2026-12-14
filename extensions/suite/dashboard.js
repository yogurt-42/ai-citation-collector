const $ = (id) => document.getElementById(id);
const S = globalThis.DoubaoShared;

const TASK_STATUS = {
  pending: "等待",
  running: "正在采集",
  paused: "已暂停",
  success: "已完成",
  partial: "部分完成",
  failed: "失败",
  cancelled: "已取消",
};
const BATCH_STATUS = {
  queued: "等待开始",
  pending: "等待开始",
  running: "正在采集",
  paused: "已暂停",
  completed: "已完成",
  success: "已完成",
  partial: "部分完成",
  failed: "未完成",
  cancelled: "已取消",
};
const FINISHED = new Set(S.FINISHED || ["success", "partial", "failed", "cancelled"]);
const SUCCESS = new Set(S.SUCCESS || ["success", "partial"]);
const MATCHING = new Set(["pending", "created", "running", "processing", "matching", "updating", "comparing", "resolving", "resolving_short_links", "aggregating", "finalizing"]);

let state = { version: 1, projects: [], batches: [], queue: [], activeBatchId: null, worker: {}, settings: {} };
let selectedId = "";
let articleFilter = "all";
let imported = null;
let importSerial = 0;
let importing = false;
let creating = false;
let submitting = false;
let exporting = false;
let deleting = false;
let nameEdited = false;
let deleteId = "";
let detailBatchId = "";
let detailTaskId = "";
let detailArticleIndex = null;
let toastTimer = null;
let loadSerial = 0;
let storageTimer = null;
const actionLocks = new Set();

function errorMessage(error, fallback = "操作失败") {
  if (typeof error === "string") return error;
  return error?.message || fallback;
}

function readSelection() {
  try { return localStorage.getItem("doubaoSuiteSelectedProject") || ""; } catch { return ""; }
}

function saveSelection() {
  try {
    if (selectedId) localStorage.setItem("doubaoSuiteSelectedProject", selectedId);
    else localStorage.removeItem("doubaoSuiteSelectedProject");
  } catch {}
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
    else if (key === "checked" || key === "disabled" || key === "tabIndex") node[key] = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function button(label, className, onClick, extra = {}, ...children) {
  return el("button", { type: "button", className, onClick, ...extra }, label, ...children);
}

function toast(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = errorMessage(message);
  $("toast").classList.remove("hidden");
  toastTimer = setTimeout(() => $("toast").classList.add("hidden"), 3400);
}

function shortDate(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "时间未知";
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function fullDate(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "时间未知";
  return date.toLocaleString("zh-CN", { hour12: false });
}

function safeUrl(value) {
  if (!value) return "";
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch { return ""; }
}

function externalLink(label, value) {
  const href = safeUrl(value);
  if (!href) return el("span", { className: "muted" }, "链接不可用");
  return el("a", { href, target: "_blank", rel: "noreferrer", title: href }, label);
}

function sortedProjects() {
  return [...state.projects].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
}

function selectedProject() {
  return state.projects.find((project) => project.id === selectedId) || null;
}

function projectBatches(projectId) {
  return state.batches
    .filter((batch) => batch.projectId === projectId)
    .sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
}

function liveBatch() {
  const batch = state.batches.find((item) => item.id === state.activeBatchId);
  return batch && ["running", "paused"].includes(batch.status) ? batch : null;
}

function counts(batch) {
  const tasks = Array.isArray(batch?.tasks) ? batch.tasks : [];
  const success = tasks.filter((task) => SUCCESS.has(task.status)).length;
  const failed = tasks.filter((task) => task.status === "failed").length;
  const cancelled = tasks.filter((task) => task.status === "cancelled").length;
  const pending = tasks.filter((task) => ["pending", "running", "paused"].includes(task.status)).length;
  const finished = tasks.filter((task) => FINISHED.has(task.status)).length;
  return { total: tasks.length, success, failed, cancelled, pending, finished };
}

function projectCounts(project) {
  const batches = projectBatches(project.id);
  const tasks = batches.flatMap((batch) => Array.isArray(batch.tasks) ? batch.tasks : []);
  return {
    total: tasks.length,
    finished: tasks.filter((task) => FINISHED.has(task.status)).length,
    success: tasks.filter((task) => SUCCESS.has(task.status)).length,
    failed: tasks.filter((task) => task.status === "failed").length,
  };
}

function projectStats(project) {
  const articles = Array.isArray(project?.articles) ? project.articles : [];
  const stats = project?.stats || {};
  const articleCount = stats.articleCount ?? articles.length;
  const citedCount = stats.citedCount ?? articles.filter((article) => article.isCited).length;
  return {
    articleCount,
    citedCount,
    uncitedCount: stats.uncitedCount ?? Math.max(0, articleCount - citedCount),
    referenceCount: stats.referenceCount ?? articles.reduce((sum, article) => sum + (article.evidence?.length || 0), 0),
    uniqueLinkCount: stats.uniqueLinkCount ?? 0,
    shortLinkFailureCount: stats.shortLinkFailureCount ?? 0,
  };
}

function matchStatus(project) {
  return String(project?.matchStatus?.status || project?.matchStatus || "").toLowerCase();
}

function isMatching(project) {
  return MATCHING.has(matchStatus(project));
}

function attentionBatch(project) {
  return projectBatches(project.id).find((batch) => batch.needsAttention) || null;
}

function retryableBatch(project) {
  return [...projectBatches(project.id)].reverse().find((batch) => {
    const c = counts(batch);
    return (c.failed > 0 || c.cancelled > 0) && !["running", "paused", "queued"].includes(batch.status);
  }) || null;
}

function projectStatus(project) {
  const batches = projectBatches(project.id);
  const attention = attentionBatch(project);
  if (attention) return attention.attentionType === "AUTH_REQUIRED" ? "等待你登录豆包" : "等待你完成安全验证";
  const active = batches.find((batch) => batch.id === state.activeBatchId);
  if (active?.status === "running") {
    const task = active.tasks?.find((item) => item.status === "running");
    if (task) return `正在采集第 ${task.index + 1}/${active.tasks.length} 个关键词`;
    return "正在准备下一个关键词";
  }
  if (active?.status === "paused") return "采集已暂停，可继续处理";
  if (isMatching(project)) return "正在更新引用结果";
  const queued = batches.find((batch) => batch.status === "queued" && state.queue.includes(batch.id));
  if (queued) {
    const position = state.queue.indexOf(queued.id) + 1;
    return `等待自动开始，排第 ${position} 位`;
  }
  if (project.matchError) return "引用结果更新失败";
  if (!batches.length) return "等待添加关键词";
  if (retryableBatch(project)) return "有关键词未成功，可一键重试";
  if (batches.some((batch) => ["running", "paused"].includes(batch.status))) return BATCH_STATUS[batches.find((batch) => ["running", "paused"].includes(batch.status)).status];
  return "检测完成，可以导出结果";
}

function projectTone(project) {
  if (attentionBatch(project) || projectBatches(project.id).some((batch) => batch.status === "paused")) return "warn";
  if (project.matchError || retryableBatch(project)) return "error";
  if (isMatching(project) || projectBatches(project.id).some((batch) => ["running", "queued"].includes(batch.status))) return "running";
  return projectBatches(project.id).length ? "done" : "";
}

function selectProject(id) {
  selectedId = id || "";
  saveSelection();
  if ($("article-dialog").open) $("article-dialog").close();
  if ($("batch-dialog").open) $("batch-dialog").close();
  const hash = selectedId ? `#project=${encodeURIComponent(selectedId)}` : "";
  history.replaceState(null, "", `${location.pathname}${location.search}${hash}`);
  render();
}

async function run(type, payload = {}, success = "", lock = "") {
  const key = lock || `${type}:${payload.batchId || payload.projectId || "global"}`;
  if (actionLocks.has(key)) return null;
  actionLocks.add(key);
  try {
    const result = await send(type, payload);
    if (success) toast(typeof success === "function" ? success(result) : success);
    await load();
    return result;
  } catch (error) {
    toast(errorMessage(error));
    return null;
  } finally {
    actionLocks.delete(key);
  }
}

/* 模板与导出 */

async function downloadTemplate() {
  try {
    if (!globalThis.XLSX) throw new Error("表格组件未加载，请重新打开页面");
    const rows = [
      ["文章ID", "文章标题", "发布状态", "发布时间", "发布链接"],
      ["A001", "示例文章标题", "发布成功", "2026-01-01 10:00", "https://example.com/article/1"],
    ];
    const sheet = globalThis.XLSX.utils.aoa_to_sheet(rows);
    sheet["!cols"] = [{ wch: 16 }, { wch: 36 }, { wch: 14 }, { wch: 22 }, { wch: 46 }];
    const workbook = globalThis.XLSX.utils.book_new();
    globalThis.XLSX.utils.book_append_sheet(workbook, sheet, "文章表格");
    const bytes = globalThis.XLSX.write(workbook, { type: "array", bookType: "xlsx", compression: true });
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    try {
      await chrome.downloads.download({ url, filename: "文章表格模板.xlsx", saveAs: false, conflictAction: "uniquify" });
      toast("表格模板已提交下载");
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  } catch (error) {
    toast(`模板下载失败：${errorMessage(error)}`);
  }
}

async function exportProject() {
  const project = selectedProject();
  if (!project || exporting || !projectStats(project).articleCount) return;
  exporting = true;
  renderProjectActions(project);
  try {
    await globalThis.CitationExporter.exportJob(project);
    toast("结果表格已提交下载");
  } catch (error) {
    toast(`导出失败：${errorMessage(error)}`);
  } finally {
    exporting = false;
    renderProjectActions(selectedProject());
  }
}

async function exportZip(batch) {
  if (!batch) return;
  try {
    const entries = S.buildTxtEntries(batch);
    if (entries.length <= 1) {
      toast("这次采集还没有可导出的回答");
      return;
    }
    const bytes = S.buildZip(entries);
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
    try {
      await chrome.downloads.download({ url, filename: S.zipFilename(batch), saveAs: false, conflictAction: "uniquify" });
      toast("本次采集 ZIP 已提交下载");
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  } catch (error) {
    toast(`ZIP 导出失败：${errorMessage(error)}`);
  }
}

/* 侧栏与项目主页 */

function renderHeader() {
  const active = liveBatch();
  const attention = state.batches.find((batch) => batch.needsAttention);
  const node = $("worker-state");
  node.className = "worker-state";
  let text = "当前空闲";
  if (attention) {
    node.classList.add("warn");
    text = "需要你处理";
  } else if (active?.status === "running") {
    node.classList.add("on");
    text = "正在自动处理";
  } else if (active?.status === "paused") text = "已暂停";
  else if (state.queue.length) text = `${state.queue.length} 次采集待开始`;
  node.querySelector("span").textContent = text;
  document.title = attention ? "【需要处理】豆包采集匹配" : active ? "正在自动处理 · 豆包采集匹配" : "豆包采集匹配";
}

function renderSide() {
  const projects = sortedProjects();
  $("project-count").textContent = projects.length || "";
  const list = $("project-list");
  list.replaceChildren();
  if (!projects.length) {
    list.append(el("div", { className: "side-empty" }, "上传第一份表格后，项目会保存在这里"));
    return;
  }
  for (const project of projects) {
    const stats = projectStats(project);
    const progress = projectCounts(project);
    const status = projectStatus(project);
    const live = projectBatches(project.id).some((batch) => ["running", "queued"].includes(batch.status)) || isMatching(project);
    const remove = button("×", "remove", (event) => {
      event.stopPropagation();
      openDelete(project);
    }, { title: "删除项目", "aria-label": `删除项目${project.name || ""}` });
    const mini = live && progress.total
      ? el("div", { className: "mini" }, el("i", { style: `width:${progress.total ? progress.finished / progress.total * 100 : 0}%` }))
      : null;
    const item = el("div", {
      className: `side-item ${project.id === selectedId ? "selected" : ""}`,
      role: "button",
      tabIndex: 0,
      title: project.name || "未命名项目",
      onClick: () => selectProject(project.id),
      onKeydown: (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          selectProject(project.id);
        }
      },
    }, el("div", { className: "body" },
      el("div", { className: "t clamp" }, project.name || "未命名项目"),
      mini,
      el("div", { className: "m" }, el("span", { className: "count" }, `${stats.citedCount}/${stats.articleCount}`), el("span", { className: "status" }, status))),
    el("div", { className: "tail" }, remove));
    list.append(item);
  }
}

function renderJourney(project) {
  const batches = projectBatches(project.id);
  const busy = batches.some((batch) => ["running", "paused", "queued"].includes(batch.status)) || isMatching(project);
  const stepState = {
    upload: "done",
    keywords: batches.length ? "done" : "current",
    auto: batches.length ? (busy ? "current" : "done") : "",
    export: batches.length && !busy ? "current" : "",
  };
  $("steps").querySelectorAll("li").forEach((item) => {
    item.className = stepState[item.dataset.step] || "";
    if (item.classList.contains("current")) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
  });
}

function attentionContent(batch, titleNode, textNode, actionsNode) {
  const auth = batch.attentionType === "AUTH_REQUIRED";
  const auto = state.settings.autoResume && !batch.autoResumeBlocked;
  titleNode.textContent = auth ? "请先登录豆包，采集已暂停" : "请完成安全验证，采集已暂停";
  textNode.textContent = auth
    ? `点“去登录”打开豆包小窗。${auto ? "登录成功后会自动继续。" : "登录后回来点“我已登录”。"}`
    : `点“去验证”，在豆包小窗完成滑块或验证码。${auto ? "完成后会自动继续。" : "完成后回来点“我已完成验证”。"}`;
  actionsNode.replaceChildren(
    button(auth ? "去登录" : "去验证", "dark-link", () => run("OPEN_WORKER")),
    button(auth ? "我已登录" : "我已完成验证", "dark-link quiet", () => run("HUMAN_RESOLVED", { batchId: batch.id }, "已继续自动采集")),
  );
}

function renderBanner(project) {
  const banner = $("banner");
  const actions = $("banner-actions");
  actions.replaceChildren();
  banner.className = "banner hidden";
  const attention = attentionBatch(project);
  if (attention) {
    attentionContent(attention, $("banner-title"), $("banner-text"), actions);
    banner.className = "banner";
    return;
  }
  const retry = retryableBatch(project);
  if (retry) {
    const c = counts(retry);
    $("banner-title").textContent = `有 ${c.failed + c.cancelled} 个关键词没有采集成功`;
    $("banner-text").textContent = "直接点右侧按钮重试即可，不需要查看日志。已经成功的关键词和引用结果会保留。";
    actions.append(button("重试未成功的关键词", "dark-link", () => run("RETRY_FAILED", { batchId: retry.id }, (result) => result?.queued ? "已排到最前面，当前采集结束后开始" : "开始重新采集")));
    banner.className = "banner error";
    return;
  }
  if (project.matchError) {
    $("banner-title").textContent = "引用结果暂时没更新成功";
    $("banner-text").textContent = project.matchError;
    banner.className = "banner error";
    return;
  }
  const warnings = Array.isArray(project.warnings) ? project.warnings.filter(Boolean) : [];
  const shortFailures = projectStats(project).shortLinkFailureCount;
  if (shortFailures && !warnings.some((warning) => String(warning).includes("短链"))) warnings.push(`${shortFailures} 个短链接暂时无法读取，相关证据可能不完整`);
  if (warnings.length) {
    $("banner-title").textContent = "结果提醒";
    $("banner-text").textContent = warnings.join("\n");
    banner.className = "banner info";
  }
}

function renderProjectActions(project) {
  const add = $("add-keywords");
  if (!project) {
    add.disabled = true;
    $("export-job").disabled = true;
    return;
  }
  add.textContent = projectBatches(project.id).length ? "添加更多关键词" : "添加关键词并开始";
  add.disabled = submitting;
  $("export-job").textContent = exporting ? "正在导出" : "导出结果";
  $("export-job").disabled = exporting || !projectStats(project).articleCount;
}

function batchTone(batch) {
  if (batch.needsAttention || batch.status === "paused") return "warn";
  if (batch.status === "failed") return "error";
  if (["running", "queued", "pending"].includes(batch.status)) return "running";
  if (["completed", "success", "partial"].includes(batch.status)) return "done";
  return "";
}

function batchStatus(batch) {
  if (batch.needsAttention) return batch.attentionType === "AUTH_REQUIRED" ? "等待登录" : "等待验证";
  if (batch.status === "queued") {
    const position = state.queue.indexOf(batch.id) + 1;
    return position > 0 ? `等待开始 · 第 ${position} 位` : "等待开始";
  }
  return BATCH_STATUS[batch.status] || "等待处理";
}

function renderBatches(project) {
  const batches = projectBatches(project.id);
  const list = $("batch-list");
  list.replaceChildren();
  if (!batches.length) {
    list.append(el("div", { className: "batch-empty" }, "还没有采集记录。点击上方“添加关键词并开始”，就会在这里看到进度。"));
    return;
  }
  batches.forEach((batch, index) => {
    const c = counts(batch);
    const card = button("", "batch-card", () => openBatch(batch.id), { "aria-label": `查看第 ${index + 1} 次采集详情` },
      el("div", { className: "card-top" }, el("h3", {}, `第 ${index + 1} 次采集`), el("span", { className: `status-pill ${batchTone(batch)}` }, batchStatus(batch))),
      el("div", { className: "mini" }, el("i", { style: `width:${c.total ? c.finished / c.total * 100 : 0}%` })),
      el("div", { className: "card-meta" },
        el("span", {}, `${c.finished}/${c.total} 个已处理`),
        el("span", {}, `成功 ${c.success}`),
        el("span", { className: c.failed ? "bad" : "" }, `失败 ${c.failed}`),
        el("span", {}, shortDate(batch.createdAt))));
    list.append(card);
  });
}

function render() {
  const projects = sortedProjects();
  if (!projects.some((project) => project.id === selectedId)) {
    selectedId = projects[0]?.id || "";
    saveSelection();
  }
  renderHeader();
  renderSide();
  const project = selectedProject();
  $("empty").classList.toggle("hidden", Boolean(project));
  $("view").classList.toggle("hidden", !project);
  if (!project) return;

  $("title").textContent = project.name || "未命名项目";
  $("title").title = project.name || "未命名项目";
  const meta = [`${shortDate(project.createdAt)} 创建`, project.fileName || "文章表格", `${projectStats(project).articleCount} 篇可检测文章`];
  if (project.skippedCount) meta.push(`已跳过 ${project.skippedCount} 行`);
  $("meta").replaceChildren(...meta.map((text) => el("span", {}, text)));
  renderProjectActions(project);
  renderJourney(project);
  renderBanner(project);

  const stats = projectStats(project);
  const progress = projectCounts(project);
  $("cited-num").textContent = stats.citedCount;
  $("article-num").textContent = `/ ${stats.articleCount}`;
  $("kv-uncited").textContent = stats.uncitedCount;
  $("kv-uncited").className = stats.uncitedCount ? "red" : "";
  $("kv-keywords").textContent = `${progress.finished} / ${progress.total}`;
  $("kv-links").textContent = stats.referenceCount;
  $("kv-links").title = `${stats.uniqueLinkCount} 个不同链接`;
  const status = $("current-status");
  status.textContent = projectStatus(project);
  status.className = `status-pill ${projectTone(project)}`;
  const percent = progress.total ? Math.round(progress.finished / progress.total * 100) : 0;
  $("progress-label").textContent = progress.total ? `${progress.finished}/${progress.total} 个关键词已处理 · ${percent}%` : "添加关键词后，这里会显示实时进度";
  $("project-progress-wrap").classList.toggle("hidden", !progress.total);
  $("project-progress").setAttribute("aria-valuenow", String(percent));
  $("project-progress-fill").style.width = `${percent}%`;

  renderBatches(project);
  renderTabs(project);
  renderRows(project);
  if ($("batch-dialog").open) renderBatchDialog();
  if ($("article-dialog").open && detailArticleIndex != null) {
    const article = project.articles?.[detailArticleIndex];
    if (article) fillArticleDetail(article);
    else $("article-dialog").close();
  }
}

/* 每次采集详情 */

function logText(batch, onlyTaskId = "") {
  return (batch.logs || []).filter((log) => !onlyTaskId || log.taskId === onlyTaskId).map((log) => {
    const task = batch.tasks?.find((item) => item.id === log.taskId);
    const time = new Date(log.time).toLocaleTimeString("zh-CN", { hour12: false });
    return `${time}  ${task ? `第${task.index + 1}题  ` : ""}${log.message || ""}`;
  }).join("\n");
}

function cancelBatch(batch) {
  if (!batch) return;
  if (confirm(`取消这次采集？\n\n尚未完成的关键词不会再处理，已经得到的回答和引用结果会保留。`)) {
    run("CANCEL_BATCH", { batchId: batch.id }, "这次采集已取消");
  }
}

function renderBatchActions(batch) {
  const box = $("batch-actions");
  box.replaceChildren();
  const c = counts(batch);
  const exportButton = button("导出本次 ZIP", "ob", () => exportZip(batch), { disabled: !c.success });
  if (batch.status === "running") {
    box.append(
      button("暂停", "ob", () => run("PAUSE_BATCH", { batchId: batch.id }, "已暂停，当前关键词处理完后会停下")),
      button("取消", "tb danger", () => cancelBatch(batch)),
      exportButton,
    );
  } else if (batch.status === "paused") {
    if (!batch.needsAttention) box.append(button("继续", "pb", () => run("RESUME_BATCH", { batchId: batch.id }, "已继续自动采集")));
    box.append(button("取消", "tb danger", () => cancelBatch(batch)), exportButton);
  } else if (batch.status === "queued" || batch.status === "pending") {
    if (!liveBatch()) box.append(button("立即开始", "pb", () => run("START_QUEUED_NOW", { batchId: batch.id }, "已开始采集")));
    const position = state.queue.indexOf(batch.id);
    if (position > 0) {
      box.append(button("移到最前面", "ob", () => {
        const order = [batch.id, ...state.queue.filter((id) => id !== batch.id)];
        run("REORDER_QUEUE", { order }, "已移到队列最前面");
      }));
    }
    box.append(button("取消", "tb danger", () => cancelBatch(batch)), exportButton);
  } else {
    if (c.failed || c.cancelled) {
      box.append(button(`重试未成功的 ${c.failed + c.cancelled} 题`, "pb", () => run("RETRY_FAILED", { batchId: batch.id }, (result) => result?.queued ? "已排到最前面" : "开始重新采集")));
    }
    box.append(exportButton);
  }
}

function renderBatchDialog() {
  const batch = state.batches.find((item) => item.id === detailBatchId);
  if (!batch) {
    if ($("batch-dialog").open) $("batch-dialog").close();
    return;
  }
  const batches = projectBatches(batch.projectId);
  const index = Math.max(0, batches.findIndex((item) => item.id === batch.id));
  const c = counts(batch);
  $("batch-title").textContent = `第 ${index + 1} 次采集`;
  $("batch-meta").textContent = `${shortDate(batch.createdAt)} 创建 · 共 ${c.total} 个关键词 · ${batchStatus(batch)}`;
  $("batch-progress").textContent = `${c.finished}/${c.total} 个已处理 · 成功 ${c.success} · 失败 ${c.failed} · 等待 ${c.pending}`;
  renderBatchActions(batch);

  const banner = $("batch-banner");
  const actions = $("batch-banner-actions");
  actions.replaceChildren();
  banner.className = "banner hidden";
  if (batch.needsAttention) {
    attentionContent(batch, $("batch-banner-title"), $("batch-banner-text"), actions);
    banner.className = "banner";
  } else if (batch.error) {
    $("batch-banner-title").textContent = "本次采集中断过";
    $("batch-banner-text").textContent = batch.error;
    banner.className = "banner info";
  }

  const tasks = Array.isArray(batch.tasks) ? batch.tasks : [];
  if (!tasks.some((task) => task.id === detailTaskId)) {
    detailTaskId = (tasks.find((task) => task.status === "running") || tasks.find((task) => task.status === "failed") || tasks[0])?.id || "";
  }
  const rows = $("batch-rows");
  rows.replaceChildren();
  tasks.forEach((task) => {
    const row = el("tr", {
      className: task.id === detailTaskId ? "selected" : "",
      tabIndex: 0,
      dataset: undefined,
      "data-task-id": task.id,
      "aria-selected": task.id === detailTaskId ? "true" : "false",
      onClick: () => { detailTaskId = task.id; renderBatchDialog(); },
      onKeydown: (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          detailTaskId = task.id;
          renderBatchDialog();
        }
      },
    },
    el("td", {}, task.keyword || task.prompt || "未命名关键词"),
    el("td", { className: `status-text ${task.status}` }, TASK_STATUS[task.status] || "等待"),
    el("td", {}, `${task.sources?.length || 0} 条`));
    rows.append(row);
  });
  if (!tasks.length) rows.append(el("tr", { className: "empty-row" }, el("td", { colspan: "3" }, "这次采集没有关键词")));
  fillTaskDetail(batch);
  $("batch-logs").textContent = logText(batch) || "暂无日志";
}

function fillTaskDetail(batch) {
  const task = batch.tasks?.find((item) => item.id === detailTaskId) || null;
  if (!task) {
    $("task-detail-title").textContent = "选择一个关键词";
    $("task-detail-status").textContent = "";
    $("task-answer").textContent = "暂无回答";
    $("task-sources").replaceChildren();
    $("task-conversation").replaceChildren();
    $("retry-task").classList.add("hidden");
    return;
  }
  $("task-detail-title").textContent = `${task.index + 1}. ${task.keyword || task.prompt || "未命名关键词"}`;
  $("task-detail-status").textContent = TASK_STATUS[task.status] || "等待";
  $("task-detail-status").className = `status-pill ${task.status === "running" ? "running" : SUCCESS.has(task.status) ? "done" : task.status === "failed" ? "error" : ""}`;
  const conversation = $("task-conversation");
  conversation.replaceChildren();
  if (task.conversationUrl) conversation.append(externalLink("打开原豆包对话 ↗", task.conversationUrl));
  const warning = [task.error, ...(task.warnings || [])].filter(Boolean).join("\n");
  $("task-warning").textContent = warning;
  $("task-warning").classList.toggle("hidden", !warning);
  $("retry-task").classList.toggle("hidden", !FINISHED.has(task.status));
  $("task-answer").textContent = task.answer || (task.status === "failed" ? "这次没有采集到回答，可以点击上方按钮重试。" : "暂无回答");
  $("task-thinking").textContent = task.thinking || "未采集到页面可见的思考过程";
  $("task-logs").textContent = logText(batch, task.id) || "本题暂无日志";
  $("task-source-count").textContent = `${task.sources?.length || 0} 条`;
  const sources = $("task-sources");
  sources.replaceChildren();
  (task.sources || []).forEach((source, index) => {
    sources.append(el("div", { className: "source" },
      el("span", { className: "i" }, String(index + 1).padStart(2, "0")),
      el("div", {},
        externalLink(source.title || source.url || "参考资料", source.url),
        el("span", { className: "u", title: source.url || "" }, source.url || "链接不可用"))));
  });
  if (!task.sources?.length) sources.append(el("div", { className: "empty-detail" }, "这次回答没有采集到信源链接"));
}

function openBatch(batchId) {
  const batch = state.batches.find((item) => item.id === batchId);
  if (!batch) return;
  detailBatchId = batchId;
  detailTaskId = "";
  renderBatchDialog();
  if (!$("batch-dialog").open) {
    $("batch-dialog").showModal();
    $("batch-dialog").querySelector(".close").focus();
  }
}

/* 文章列表与证据 */

function renderTabs(project) {
  const articles = Array.isArray(project.articles) ? project.articles : [];
  const cited = articles.filter((article) => article.isCited).length;
  const tabs = [["all", "全部", articles.length], ["cited", "已引用", cited], ["uncited", "未引用", articles.length - cited]];
  $("tabs").replaceChildren(...tabs.map(([key, label, count]) => button(label, `tab ${articleFilter === key ? "on" : ""}`, () => {
    articleFilter = key;
    renderTabs(project);
    renderRows(project);
  }, { role: "tab", "aria-selected": articleFilter === key ? "true" : "false" }, el("b", {}, count))));
}

function renderRows(project) {
  const query = $("search").value.trim().toLocaleLowerCase();
  const articles = Array.isArray(project.articles) ? project.articles : [];
  const rows = articles.map((article, index) => ({ article, index })).filter(({ article }) => {
    if (articleFilter === "cited" && !article.isCited) return false;
    if (articleFilter === "uncited" && article.isCited) return false;
    if (!query) return true;
    const keywords = (article.keywords || []).map((keyword) => keyword.keyword).join("\n");
    return `${article.articleId || ""}\n${article.title || ""}\n${keywords}`.toLocaleLowerCase().includes(query);
  });
  const body = $("rows");
  body.replaceChildren();
  for (const { article, index } of rows) {
    const keywords = (article.keywords || []).map((keyword) => `${keyword.keyword || "未命名关键词"} × ${keyword.count ?? 0}`).join("、");
    const count = article.citationCount ?? article.evidence?.length ?? 0;
    const row = el("tr", {
      tabIndex: 0,
      "data-index": index,
      onClick: () => openArticle(index),
      onKeydown: (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openArticle(index);
        }
      },
    },
    el("td", { className: "article-cell" }, el("div", { className: "article-title" }, article.title || "未命名文章"), el("span", { className: "article-id" }, `文章ID：${article.articleId || "（空）"}`)),
    el("td", { className: `status-cell ${article.isCited ? "cited" : "uncited"}` }, el("span", { className: "dot" }), article.isCited ? "已引用" : "未引用"),
    el("td", { className: "count-cell" }, `${count} 次`),
    el("td", { className: "keyword-cell", title: keywords || "暂无命中关键词" }, keywords || "—"),
    el("td", { className: "view-cell" }, "查看"));
    body.append(row);
  }
  if (!rows.length) {
    const message = query ? "没有搜到相关文章" : articles.length ? "这一栏暂时没有文章" : "没有可显示的文章";
    body.append(el("tr", { className: "empty-row" }, el("td", { colspan: "5" }, message)));
  }
}

function evidenceMeta(evidence) {
  const batches = projectBatches(selectedId);
  const batchIndex = batches.findIndex((batch) => batch.id === evidence.batchId);
  const parts = [batchIndex >= 0 ? `第 ${batchIndex + 1} 次采集` : evidence.batchName || "采集记录"];
  if (evidence.taskIndex != null && Number.isFinite(Number(evidence.taskIndex))) parts.push(`第 ${Number(evidence.taskIndex) + 1} 个关键词`);
  if (evidence.keyword) parts.push(`关键词：${evidence.keyword}`);
  if (evidence.collectedAt) parts.push(`采集于 ${fullDate(evidence.collectedAt)}`);
  return parts.join(" · ");
}

function evidenceLinks(evidence) {
  return el("div", { className: "evidence-links" },
    evidence.url ? externalLink("打开命中链接 ↗", evidence.url) : null,
    evidence.conversationUrl ? externalLink("打开原豆包对话 ↗", evidence.conversationUrl) : null);
}

function fillArticleDetail(article) {
  $("detail-title").textContent = article.title || "未命名文章";
  const count = article.citationCount ?? article.evidence?.length ?? 0;
  $("detail-meta").textContent = `文章ID：${article.articleId || "（空）"} · 发布时间：${article.publishedAt || "未填写"} · ${article.isCited ? "已引用" : "未引用"} · 累计 ${count} 次`;
  $("detail-publish").replaceChildren(externalLink(article.publishUrl || "打开发布链接", article.publishUrl));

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
  } else firstBox.append(el("span", { className: "muted" }, "目前还没有命中参考资料"));

  const keywords = Array.isArray(article.keywords) ? article.keywords : [];
  $("keyword-count").textContent = `${keywords.length} 个`;
  const keywordBox = $("detail-keywords");
  keywordBox.replaceChildren();
  keywords.forEach((keyword) => keywordBox.append(el("span", { className: "keyword-stat" }, keyword.keyword || "未命名关键词", el("b", {}, `${keyword.count ?? 0} 次`))));
  if (!keywords.length) keywordBox.append(el("span", { className: "empty-detail" }, "暂无命中关键词"));

  $("evidence-count").textContent = `${evidence.length} 条`;
  const evidenceBox = $("detail-evidence");
  evidenceBox.replaceChildren();
  evidence.forEach((item, index) => {
    evidenceBox.append(el("article", { className: "evidence" },
      el("div", { className: "e-head" }, el("span", { className: "e-index" }, String(index + 1).padStart(2, "0")), el("div", { className: "e-title" }, item.title || item.url || "参考资料")),
      el("div", { className: "e-meta" }, evidenceMeta(item)),
      evidenceLinks(item)));
  });
  if (!evidence.length) evidenceBox.append(el("div", { className: "empty-detail" }, "这篇文章还没有引用证据"));
}

function openArticle(index) {
  const article = selectedProject()?.articles?.[index];
  if (!article) return;
  detailArticleIndex = index;
  fillArticleDetail(article);
  if (!$("article-dialog").open) {
    $("article-dialog").showModal();
    $("article-dialog").querySelector(".close").focus();
  }
}

/* 上传文章 */

function updateCreateForm() {
  const ready = Boolean(imported?.articles?.length);
  $("submit-create").disabled = importing || creating || !ready;
  $("submit-create").textContent = creating ? "正在创建项目…" : "创建项目，添加关键词";
  if (importing) $("create-note").textContent = "正在读取文章表格，请稍候";
  else if (ready) $("create-note").textContent = `将创建含 ${imported.articles.length} 篇文章的项目`;
  else $("create-note").textContent = "上传后，下一步添加关键词";
}

function resetCreateForm() {
  importSerial += 1;
  imported = null;
  importing = false;
  nameEdited = false;
  $("article-file").value = "";
  $("file-label").textContent = "把表格拖到这里，或点击选择";
  $("file-help").textContent = "支持 xlsx、csv、tsv；只读取第一张工作表";
  $("import-summary").className = "countline empty";
  $("import-summary").textContent = "表格需包含下面五列，发布成功且填写链接的文章才能检测";
  $("project-name").value = "";
  $("create-error").textContent = "";
  updateCreateForm();
}

function openCreate() {
  if (creating) return;
  if (!$("create-dialog").open) resetCreateForm();
  if ($("keyword-dialog").open) $("keyword-dialog").close();
  if (!$("create-dialog").open) {
    $("create-dialog").showModal();
    $("article-file").focus();
  }
}

async function handleFile(file) {
  if (!file || creating) return;
  const serial = ++importSerial;
  imported = null;
  importing = true;
  $("create-error").textContent = "";
  $("file-label").textContent = file.name;
  $("file-help").textContent = "正在检查表格内容…";
  $("import-summary").className = "countline empty";
  $("import-summary").textContent = "正在读取并校验文章表格…";
  if (!nameEdited || !$("project-name").value.trim()) {
    $("project-name").value = file.name.replace(/\.[^.]+$/, "") || "文章检测项目";
  }
  updateCreateForm();
  try {
    const result = await globalThis.ArticleImport.parseFile(file);
    if (serial !== importSerial) return;
    imported = result;
    $("file-help").textContent = "表格已读取，可以创建项目";
    $("import-summary").className = `countline ${result.articles.length ? "" : "error"}`;
    $("import-summary").textContent = `可检测 ${result.articles.length} 篇，跳过 ${result.skippedCount} 行（共读取 ${result.totalRows} 行）`;
    if (!result.articles.length) $("create-error").textContent = "没有可检测的文章，请检查发布状态和发布链接";
  } catch (error) {
    if (serial !== importSerial) return;
    imported = null;
    const message = errorMessage(error, "文章表格读取失败");
    $("file-help").textContent = "表格有问题，请修改后重新选择";
    $("import-summary").className = "countline error";
    $("import-summary").textContent = message;
    $("create-error").textContent = message;
  } finally {
    if (serial === importSerial) {
      importing = false;
      updateCreateForm();
    }
  }
}

async function submitCreate() {
  if (!imported?.articles?.length || importing || creating) return;
  const fileName = imported.fileName;
  const name = $("project-name").value.trim() || fileName.replace(/\.[^.]+$/, "") || "文章检测项目";
  creating = true;
  $("create-error").textContent = "";
  updateCreateForm();
  try {
    const result = await send("CREATE_PROJECT", {
      name,
      fileName,
      articles: imported.articles,
      totalRows: imported.totalRows,
      skippedCount: imported.skippedCount,
    });
    if (!result?.projectId) throw new Error("后台没有返回新项目，请重试");
    selectedId = result.projectId;
    saveSelection();
    history.replaceState(null, "", `${location.pathname}${location.search}#project=${encodeURIComponent(selectedId)}`);
    $("create-dialog").close();
    await load();
    toast("项目已创建，接着添加关键词");
    openKeywords();
  } catch (error) {
    $("create-error").textContent = errorMessage(error, "创建项目失败，请重试");
  } finally {
    creating = false;
    updateCreateForm();
  }
}

/* 添加关键词 */

function updateKeywordForm() {
  const raw = $("keywords").value;
  const keywords = S.parseKeywords(raw);
  const duplicates = S.countDuplicates(keywords);
  const line = $("countline");
  line.className = `countline ${keywords.length ? "" : "empty"}`;
  line.textContent = keywords.length
    ? `共 ${keywords.length} 个关键词${duplicates ? `，其中 ${duplicates} 条重复，会分别检测` : ""}`
    : "还没有输入关键词";
  const busy = Boolean(liveBatch()) || state.queue.length > 0;
  const position = state.queue.length + 1;
  $("submit-keywords").textContent = submitting ? "正在提交…" : busy ? "加入队列" : "开始自动采集";
  $("submit-keywords").disabled = submitting || !keywords.length;
  $("keyword-note").textContent = busy
    ? `前面还有任务，提交后排第 ${position} 位，会自动接着开始`
    : "提交后自动打开豆包小窗，并逐题采集、更新文章引用结果";
}

function openKeywords() {
  const project = selectedProject();
  if (!project) {
    toast("请先上传文章表格");
    return;
  }
  if ($("create-dialog").open) $("create-dialog").close();
  $("keyword-project-name").textContent = `项目：${project.name || "未命名项目"}`;
  const settings = state.settings || {};
  $("interval").value = settings.intervalSeconds ?? 5;
  $("timeout").value = settings.timeoutSeconds ?? 300;
  $("attempts").value = settings.maxAttempts ?? 2;
  $("template").value = settings.template || "{keyword}";
  $("keyword-error").textContent = "";
  updateKeywordForm();
  if (!$("keyword-dialog").open) {
    $("keyword-dialog").showModal();
    $("keywords").focus();
  }
}

async function submitKeywords() {
  const project = selectedProject();
  const raw = $("keywords").value;
  const keywords = S.parseKeywords(raw);
  if (!project || !keywords.length || submitting) return;
  const template = $("template").value.trim();
  if (!template.includes("{keyword}")) {
    $("keyword-error").textContent = "提问模板需要包含 {keyword}，或恢复为 {keyword}";
    return;
  }
  submitting = true;
  $("keyword-error").textContent = "";
  updateKeywordForm();
  try {
    const result = await send("ADD_KEYWORDS", {
      projectId: project.id,
      keywords: raw,
      config: {
        intervalSeconds: Number($("interval").value),
        timeoutSeconds: Number($("timeout").value),
        maxAttempts: Number($("attempts").value),
        template,
      },
    });
    $("keywords").value = "";
    $("keyword-dialog").close();
    toast(result?.queued ? `已加入队列，排第 ${result.position} 位` : "已开始自动采集并更新引用结果");
    await load();
  } catch (error) {
    $("keyword-error").textContent = errorMessage(error, "提交失败，请重试");
  } finally {
    submitting = false;
    updateKeywordForm();
  }
}

/* 删除与设置 */

function openDelete(project) {
  if (!project || deleting) return;
  deleteId = project.id;
  $("delete-text").textContent = `确定永久删除「${project.name || "未命名项目"}」吗？项目中的 ${projectStats(project).articleCount} 篇文章检测结果也会被删除。`;
  if (!$("delete-dialog").open) {
    $("delete-dialog").showModal();
    $("cancel-delete").focus();
  }
}

async function confirmDelete() {
  const project = state.projects.find((item) => item.id === deleteId);
  if (!project || deleting) return;
  deleting = true;
  $("confirm-delete").disabled = true;
  try {
    await send("DELETE_PROJECT", { projectId: project.id });
    $("delete-dialog").close();
    if (selectedId === project.id) selectedId = "";
    saveSelection();
    toast("项目及其采集、引用结果已删除");
    await load();
  } catch (error) {
    toast(`删除失败：${errorMessage(error)}`);
  } finally {
    deleting = false;
    $("confirm-delete").disabled = false;
  }
}

function openSettings() {
  $("set-notify").checked = Boolean(state.settings.notifyEnabled);
  $("set-sound").checked = Boolean(state.settings.soundEnabled);
  $("set-auto").checked = Boolean(state.settings.autoResume);
  if (!$("settings-dialog").open) {
    $("settings-dialog").showModal();
    $("set-notify").focus();
  }
}

/* 加载、路由与事件 */

async function load() {
  const serial = ++loadSerial;
  try {
    const result = await send("GET_STATE");
    if (serial !== loadSerial) return;
    state = {
      version: 1,
      ...result,
      projects: Array.isArray(result?.projects) ? result.projects : [],
      batches: Array.isArray(result?.batches) ? result.batches : [],
      queue: Array.isArray(result?.queue) ? result.queue : [],
      worker: result?.worker || {},
      settings: result?.settings || {},
    };
    render();
  } catch (error) {
    if (serial === loadSerial) toast(errorMessage(error, "读取项目失败"));
  }
}

function route() {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""));
  const fromHash = params.get("project");
  if (fromHash && state.projects.some((project) => project.id === fromHash)) {
    selectedId = fromHash;
    saveSelection();
    render();
  }
  const shouldCreate = params.get("create") === "1";
  const shouldAdd = params.get("addKeywords") === "1";
  if (shouldCreate) openCreate();
  else if (shouldAdd) openKeywords();
  if (shouldCreate || shouldAdd) {
    const next = new URLSearchParams();
    if (selectedId) next.set("project", selectedId);
    history.replaceState(null, "", `${location.pathname}${location.search}${next.toString() ? `#${next}` : ""}`);
  }
}

for (const dialog of document.querySelectorAll("dialog")) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
}
for (const node of document.querySelectorAll("[data-close]")) {
  node.addEventListener("click", () => node.closest("dialog").close());
}

$("new-project").addEventListener("click", openCreate);
$("empty-new").addEventListener("click", openCreate);
$("empty-template").addEventListener("click", downloadTemplate);
$("create-template").addEventListener("click", downloadTemplate);
$("article-file").addEventListener("change", () => handleFile($("article-file").files[0]));
$("project-name").addEventListener("input", () => { nameEdited = true; });
$("submit-create").addEventListener("click", submitCreate);

for (const eventName of ["dragenter", "dragover"]) {
  $("file-drop").addEventListener(eventName, (event) => {
    event.preventDefault();
    if (!creating) $("file-drop").classList.add("dragging");
  });
}
for (const eventName of ["dragleave", "drop"]) {
  $("file-drop").addEventListener(eventName, (event) => {
    event.preventDefault();
    $("file-drop").classList.remove("dragging");
  });
}
$("file-drop").addEventListener("drop", (event) => handleFile(event.dataTransfer?.files?.[0]));

$("add-keywords").addEventListener("click", openKeywords);
$("keywords").addEventListener("input", updateKeywordForm);
$("keywords").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    submitKeywords();
  }
});
$("submit-keywords").addEventListener("click", submitKeywords);
$("search").addEventListener("input", () => {
  const project = selectedProject();
  if (project) renderRows(project);
});
$("export-job").addEventListener("click", exportProject);
$("delete-project").addEventListener("click", () => openDelete(selectedProject()));
$("cancel-delete").addEventListener("click", () => $("delete-dialog").close());
$("confirm-delete").addEventListener("click", confirmDelete);
$("delete-dialog").addEventListener("close", () => { deleteId = ""; });

$("retry-task").addEventListener("click", () => {
  if (!detailBatchId || !detailTaskId) return;
  run("RETRY_TASK", { batchId: detailBatchId, taskId: detailTaskId }, (result) => result?.queued ? "这一题已排到最前面" : "已开始重新采集这一题");
});
for (const node of document.querySelectorAll("[data-copy]")) {
  node.addEventListener("click", async () => {
    const batch = state.batches.find((item) => item.id === detailBatchId);
    const task = batch?.tasks?.find((item) => item.id === detailTaskId);
    if (!task) return;
    try {
      await navigator.clipboard.writeText(task[node.dataset.copy] || "");
      toast("已复制");
    } catch (error) {
      toast(`复制失败：${errorMessage(error)}`);
    }
  });
}
$("batch-dialog").addEventListener("close", () => { detailBatchId = ""; detailTaskId = ""; });
$("article-dialog").addEventListener("close", () => { detailArticleIndex = null; });

$("open-worker").addEventListener("click", () => run("OPEN_WORKER"));
$("minimize-worker").addEventListener("click", () => run("MINIMIZE_WORKER", {}, "豆包小窗已收起"));
$("open-tutorial").addEventListener("click", () => globalThis.Tutorial.open());
$("open-settings").addEventListener("click", openSettings);
$("tutorial-template").addEventListener("click", downloadTemplate);
$("tutorial-replay").addEventListener("click", () => {
  globalThis.Tutorial.close();
  globalThis.Onboarding.open(true);
});
$("tutorial-start").addEventListener("click", () => {
  globalThis.Tutorial.close();
  openCreate();
});
for (const [id, key] of [["set-notify", "notifyEnabled"], ["set-sound", "soundEnabled"], ["set-auto", "autoResume"]]) {
  $(id).addEventListener("change", () => run("UPDATE_SETTINGS", { settings: { [key]: $(id).checked } }, "设置已保存"));
}
$("test-alert").addEventListener("click", () => run("TEST_ALERT", {}, "测试提醒已发送"));

chrome.storage.onChanged.addListener(() => {
  clearTimeout(storageTimer);
  storageTimer = setTimeout(load, 50);
});
window.addEventListener("hashchange", route);

selectedId = new URLSearchParams(location.search).get("project") || new URLSearchParams(location.hash.replace(/^#/, "")).get("project") || readSelection();
load().then(() => {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""));
  const hasDirectAction = params.get("create") === "1" || params.get("addKeywords") === "1";
  route();
  if (!hasDirectAction) globalThis.Onboarding?.maybeStart();
});
