const $ = (id) => document.getElementById(id);
const S = globalThis.DoubaoShared;
const STATUS = { pending: "等待", running: "采集中", paused: "已暂停", success: "已完成", partial: "已完成", failed: "失败", cancelled: "已取消" };
let state = null;
let selectedId = new URLSearchParams(location.search).get("batch") || localStorage.getItem("doubaoSelectedBatch") || "";
let filter = "all";
let detailTaskId = "";
let logOpen = false;
let dragging = false;
let toastTimer = null;
let titleTimer = null;

/* ---------- 工具 ---------- */

async function send(type, payload = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...payload });
  if (!response?.ok) throw new Error(response?.error || "操作失败");
  return response.result;
}

async function run(type, payload = {}, success = "") {
  try {
    const result = await send(type, payload);
    if (success) toast(typeof success === "function" ? success(result) : success);
    await load();
    return result;
  } catch (error) {
    toast(error.message);
    return null;
  }
}

function toast(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").classList.remove("hidden");
  toastTimer = setTimeout(() => $("toast").classList.add("hidden"), 2800);
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === "dataset") Object.assign(node.dataset, value);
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

function isLive(batch) {
  return Boolean(batch && ["running", "paused"].includes(batch.status));
}

function liveBatch() {
  const batch = state?.batches.find((item) => item.id === state.activeBatchId);
  return isLive(batch) ? batch : null;
}

function selectedBatch() {
  return state?.batches.find((batch) => batch.id === selectedId) || null;
}

function counts(batch) {
  const tasks = batch.tasks;
  const success = tasks.filter((task) => S.SUCCESS.includes(task.status)).length;
  const failed = tasks.filter((task) => task.status === "failed").length;
  const cancelled = tasks.filter((task) => task.status === "cancelled").length;
  const pending = tasks.filter((task) => task.status === "pending").length;
  const finished = tasks.filter((task) => S.FINISHED.includes(task.status)).length;
  return { total: tasks.length, success, failed, cancelled, pending, finished };
}

function shortDate(time) {
  const date = new Date(time);
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function etaText(batch) {
  if (batch.status === "paused") return "";
  const ms = S.estimateRemaining(batch);
  return ms == null ? "" : S.formatDuration(ms);
}

function select(id) {
  selectedId = id;
  localStorage.setItem("doubaoSelectedBatch", id);
  history.replaceState(null, "", location.pathname);
  render();
}

/* ---------- 导出 ---------- */

async function exportZip(batch) {
  if (!batch) return;
  const entries = S.buildTxtEntries(batch);
  if (entries.length <= 1) {
    toast("这个任务还没有采集完成的题目");
    return;
  }
  const bytes = S.buildZip(entries);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
  try {
    await chrome.downloads.download({ url, filename: S.zipFilename(batch), saveAs: false, conflictAction: "uniquify" });
    toast(`已导出 ZIP，共 ${entries.filter((entry) => entry.path.endsWith("03_最终回答.txt")).length} 题`);
  } catch (error) {
    toast(`导出失败：${error.message}`);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}

/* ---------- 侧栏 ---------- */

function sideItem(batch, { className = "", meta, tail, onClick, draggable = false, k = null, mini = null }) {
  const item = el("div", {
    className: `side-item ${className} ${batch.id === selectedId ? "selected" : ""}`,
    role: "button",
    tabindex: "0",
    title: S.batchTitle(batch),
    draggable: draggable ? "true" : null,
    dataset: { id: batch.id },
    onClick: onClick || (() => select(batch.id)),
    onKeydown: (event) => { if (event.key === "Enter") select(batch.id); },
  },
  k != null ? el("span", { className: "k" }, k) : null,
  el("div", { className: "body" },
    el("div", { className: "t clamp" }, S.batchTitle(batch)),
    mini,
    el("div", { className: "m" }, meta)),
  tail ? el("div", { className: "tail" }, tail) : null);
  return item;
}

function renderSide() {
  const live = liveBatch();
  const slot = $("running-slot");
  slot.replaceChildren();
  if (live) {
    const c = counts(live);
    const pct = c.total ? (c.finished / c.total) * 100 : 0;
    let meta;
    if (live.needsAttention) meta = el("span", { className: "warn" }, live.attentionType === "AUTH_REQUIRED" ? "需要登录豆包" : "需要人工验证");
    else if (live.status === "paused") meta = `${c.finished} / ${c.total}，已暂停`;
    else meta = `${c.finished} / ${c.total}${etaText(live) ? `，约剩 ${etaText(live)}` : ""}`;
    const mini = el("div", { className: `mini ${live.status === "paused" ? "paused" : ""}` }, el("i", { style: `width:${pct}%` }));
    slot.append(sideItem(live, { className: "running", meta, mini }));
  } else {
    slot.append(el("div", { className: "side-empty" }, "没有正在运行的任务"));
  }

  const queue = state.queue.map((id) => state.batches.find((batch) => batch.id === id)).filter(Boolean);
  $("queue-count").textContent = queue.length || "";
  const list = $("queue-list");
  list.replaceChildren();
  if (!queue.length) list.append(el("div", { className: "side-empty" }, "空"));
  queue.forEach((batch, index) => {
    const remove = button("×", "remove", (event) => {
      event.stopPropagation();
      if (confirm(`把「${S.batchTitle(batch)}」移出队列？这个任务会被删除。`)) run("CANCEL_BATCH", { batchId: batch.id }, "已移出队列");
    }, { title: "移出队列", "aria-label": "移出队列" });
    const item = sideItem(batch, { k: index + 1, meta: `${batch.tasks.length} 题`, tail: remove, draggable: true });
    attachDrag(item);
    list.append(item);
  });

  const history = state.batches.filter((batch) => !isLive(batch) && batch.status !== "queued");
  $("history-count").textContent = history.length || "";
  const hist = $("history-list");
  hist.replaceChildren();
  if (!history.length) hist.append(el("div", { className: "side-empty" }, "空"));
  for (const batch of history) {
    const c = counts(batch);
    const meta = [
      el("span", { className: c.success === c.total ? "ok" : "bad" }, `${c.success}/${c.total}`),
      batch.status === "cancelled" ? "已取消 " : "",
      shortDate(batch.createdAt).split(" ")[0],
    ];
    const zip = c.success ? button("ZIP", "zip", (event) => { event.stopPropagation(); exportZip(batch); }, { title: "导出 ZIP" }) : null;
    hist.append(sideItem(batch, { meta, tail: zip }));
  }
}

function attachDrag(item) {
  item.addEventListener("dragstart", (event) => {
    dragging = true;
    item.classList.add("dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", item.dataset.id);
  });
  item.addEventListener("dragend", () => {
    dragging = false;
    item.classList.remove("dragging");
    document.querySelectorAll(".drop-before").forEach((node) => node.classList.remove("drop-before"));
    render();
  });
  item.addEventListener("dragover", (event) => {
    event.preventDefault();
    document.querySelectorAll(".drop-before").forEach((node) => node.classList.remove("drop-before"));
    item.classList.add("drop-before");
  });
  item.addEventListener("drop", (event) => {
    event.preventDefault();
    const moved = event.dataTransfer.getData("text/plain");
    const target = item.dataset.id;
    if (!moved || moved === target) return;
    const order = state.queue.filter((id) => id !== moved);
    order.splice(order.indexOf(target), 0, moved);
    dragging = false;
    run("REORDER_QUEUE", { order });
  });
}

/* ---------- 主区域 ---------- */

function renderHeader() {
  const live = liveBatch();
  const node = $("worker-state");
  let text = "采集小窗未打开";
  let cls = "worker-state";
  if (live?.needsAttention) {
    text = live.attentionType === "AUTH_REQUIRED" ? "需要登录豆包" : "需要人工验证";
    cls += " warn";
  } else if (state.worker.tabId && live?.status === "running") {
    text = "采集小窗在后台运行";
    cls += " on";
  } else if (live?.status === "paused") {
    text = "已暂停";
  } else if (state.worker.tabId) {
    text = "采集小窗已打开";
    cls += " on";
  }
  node.className = cls;
  node.querySelector("span").textContent = text;

  clearInterval(titleTimer);
  if (live?.needsAttention) {
    let flip = false;
    titleTimer = setInterval(() => {
      flip = !flip;
      document.title = flip ? `【${text}】豆包批量采集` : "豆包批量采集";
    }, 1000);
  } else {
    document.title = live ? `${counts(live).finished}/${live.tasks.length} 豆包批量采集` : "豆包批量采集";
  }
}

function renderActions(batch) {
  const box = $("actions");
  box.replaceChildren();
  const c = counts(batch);
  const live = liveBatch();
  const zip = button("导出 ZIP", "ob", () => exportZip(batch), { disabled: !c.success });
  if (batch.status === "running") {
    box.append(button("暂停", "tb", () => run("PAUSE_BATCH", { batchId: batch.id }, "已暂停，当前这一题采完就停")));
    box.append(button("取消", "tb danger", () => cancelBatch(batch)));
    box.append(zip);
  } else if (batch.status === "paused") {
    if (!batch.needsAttention) box.append(button("继续", "tb", () => run("RESUME_BATCH", { batchId: batch.id }, "已继续")));
    box.append(button("取消", "tb danger", () => cancelBatch(batch)));
    box.append(zip);
  } else if (batch.status === "queued") {
    if (!live) box.append(button("立即开始", "tb", () => run("START_QUEUED_NOW", { batchId: batch.id }, "已开始")));
    box.append(button("移出队列", "tb danger", () => {
      if (confirm("移出队列后这个任务会被删除，确定吗？")) run("CANCEL_BATCH", { batchId: batch.id }, "已移出队列").then(() => select(""));
    }));
  } else {
    if (c.failed || c.cancelled) {
      box.append(button(`重试失败的 ${c.failed + c.cancelled} 题`, "tb", () => run("RETRY_FAILED", { batchId: batch.id }, (result) => (result?.queued ? "已排到队列最前面" : "开始重新采集"))));
    }
    box.append(button("删除", "tb danger", () => {
      if (confirm("删除这个任务和它的全部采集结果？删除后无法恢复。")) run("DELETE_BATCH", { batchId: batch.id }, "已删除").then(() => select(""));
    }));
    box.append(zip);
  }
}

function cancelBatch(batch) {
  const next = state.queue.length ? "，队列里的下一个任务会自动开始" : "";
  if (confirm(`取消这个任务？还没采集的题目不会再跑${next}。`)) run("CANCEL_BATCH", { batchId: batch.id }, "已取消");
}

function renderBanner(batch) {
  const banner = $("banner");
  const actions = $("banner-actions");
  actions.replaceChildren();
  banner.className = "banner hidden";
  if (batch.needsAttention) {
    const auth = batch.attentionType === "AUTH_REQUIRED";
    const auto = state.settings.autoResume && !batch.autoResumeBlocked;
    const running = batch.tasks.find((task) => task.status === "running");
    const which = running ? `第 ${running.index + 1} 题` : "当前题";
    $("banner-title").textContent = auth ? "豆包需要登录，采集已暂停" : "豆包要求安全验证，采集已暂停";
    $("banner-text").textContent = auth
      ? `请在采集小窗里登录豆包。${auto ? `登录后会自动从${which}继续。` : "登录后点“我已登录”。"}`
      : `${which}出现了验证码或滑块验证。${auto ? "在采集小窗里完成验证后，会自动从这一题继续。" : "完成验证后点“我已完成验证”。"}`;
    actions.append(
      button("去验证", "dark-link", () => run("OPEN_WORKER")),
      button(auth ? "我已登录" : "我已完成验证", "dark-link quiet", () => run("HUMAN_RESOLVED", { batchId: batch.id }, "已继续")),
    );
    banner.className = "banner";
    return;
  }
  if (batch.status === "queued") {
    const position = state.queue.indexOf(batch.id) + 1;
    const live = liveBatch();
    $("banner-title").textContent = `排队中，第 ${position} 位`;
    $("banner-text").textContent = live ? `「${S.batchTitle(live)}」跑完后自动开始，可在左侧拖动调整顺序。` : "马上开始。";
    banner.className = "banner info";
    return;
  }
  if (batch.error && batch.status === "running") {
    $("banner-title").textContent = "正在恢复";
    $("banner-text").textContent = batch.error;
    banner.className = "banner info";
  }
}

function renderProgress(batch) {
  const c = counts(batch);
  $("done-num").textContent = c.finished;
  $("total-num").textContent = `/ ${c.total}`;
  $("kv-success").textContent = c.success;
  $("kv-failed").textContent = c.failed;
  $("kv-failed").className = c.failed ? "red" : "";
  const eta = isLive(batch) ? etaText(batch) : "";
  $("kv-eta").textContent = eta || (batch.status === "running" ? "计算中" : "—");

  const box = $("segs");
  box.replaceChildren();
  if (c.total <= 80) {
    box.className = "segs";
    box.style.gridTemplateColumns = `repeat(${c.total}, minmax(0, 1fr))`;
    const doneTasks = batch.tasks.filter((task) => S.SUCCESS.includes(task.status));
    const n = doneTasks.length;
    batch.tasks.forEach((task) => {
      const cls = S.SUCCESS.includes(task.status) ? "d" : task.status === "failed" ? "f" : task.status === "cancelled" ? "x" : task.status === "running" ? "c" : "";
      const seg = el("button", { className: cls, title: `${task.index + 1}. ${task.prompt}`, "aria-label": `第 ${task.index + 1} 题，${STATUS[task.status] || task.status}`, onClick: () => openDetail(task.id) });
      if (cls === "d" && n > 1) {
        const i = doneTasks.indexOf(task);
        seg.style.backgroundSize = `calc(${n * 100}% + ${(n - 1) * 5}px) 100%`;
        seg.style.backgroundPosition = `${(i / (n - 1)) * 100}% 0`;
      }
      box.append(seg);
    });
  } else {
    box.className = "bar";
    box.style.gridTemplateColumns = "";
    box.append(el("i", { style: `width:${c.total ? (c.finished / c.total) * 100 : 0}%` }));
  }

  const running = batch.tasks.find((task) => task.status === "running");
  $("cur").classList.toggle("hidden", !running);
  if (running) {
    $("cur-index").textContent = `第 ${running.index + 1} 题`;
    $("cur-prompt").textContent = running.prompt;
    const step = S.phaseStep(running);
    $("steps").replaceChildren(...S.STEP_NAMES.map((name, index) => el("span", { className: index < step ? "d" : index === step ? "a" : "" }, name)));
  }
}

function renderTabs(batch) {
  const c = counts(batch);
  const tabs = [["all", "全部", c.total], ["success", "已完成", c.success], ["pending", "等待", c.pending], ["failed", "失败", c.failed]];
  if (c.cancelled) tabs.push(["cancelled", "已取消", c.cancelled]);
  if (!tabs.some(([key]) => key === filter)) filter = "all";
  $("tabs").replaceChildren(...tabs.map(([key, label, count]) => el("button", {
    className: `tab ${filter === key ? "on" : ""}`,
    onClick: () => { filter = key; renderTabs(batch); renderRows(batch); },
  }, label, el("b", {}, count))));
}

function renderRows(batch) {
  const query = $("search").value.trim().toLocaleLowerCase();
  const pad = batch.tasks.length >= 100 ? 3 : 2;
  const rows = batch.tasks.filter((task) => {
    if (filter === "success" && !S.SUCCESS.includes(task.status)) return false;
    if (filter !== "all" && filter !== "success" && task.status !== filter) return false;
    if (!query) return true;
    return `${task.prompt}\n${task.answer || ""}\n${task.error || ""}`.toLocaleLowerCase().includes(query);
  });
  const body = $("rows");
  body.replaceChildren();
  for (const task of rows) {
    const finished = S.SUCCESS.includes(task.status);
    const note = task.status === "failed" && task.error
      ? el("span", { className: "err" }, task.error)
      : finished && task.warnings?.length ? el("span", { className: "warn" }, task.warnings[0]) : null;
    body.append(el("tr", { className: task.status === "running" ? "r" : "", onClick: () => openDetail(task.id) },
      el("td", { className: "n" }, String(task.index + 1).padStart(pad, "0")),
      el("td", { className: "p" }, task.prompt, note),
      el("td", { className: `s st-${task.status}` }, el("span", { className: "dot" }), STATUS[task.status] || task.status),
      el("td", { className: "c" }, finished ? `${task.sources?.length || 0} 条信源` : "—"),
      el("td", { className: "c" }, finished ? `${(task.answer || "").length} 字` : "—"),
      el("td", { className: "v" }, finished || task.status === "failed" ? "查看" : "")));
  }
  if (!rows.length) body.append(el("tr", { className: "empty-row" }, el("td", { colspan: "6" }, query ? "没有搜到相关的题目" : "这一栏暂时没有题目")));
}

function logText(batch) {
  return (batch.logs || []).map((log) => {
    const task = batch.tasks.find((item) => item.id === log.taskId);
    const time = new Date(log.time).toLocaleTimeString("zh-CN", { hour12: false });
    return `${time}  ${task ? `第${task.index + 1}题  ` : ""}${log.message}`;
  }).join("\n");
}

function renderLog(batch) {
  const logs = batch.logs || [];
  const last = logs[logs.length - 1];
  $("log-last").textContent = last ? `${new Date(last.time).toLocaleTimeString("zh-CN", { hour12: false })}　${last.message}` : "暂无";
  $("log-toggle").textContent = logOpen ? "收起" : "展开";
  $("log-copy").classList.toggle("hidden", !logOpen);
  $("log-full").classList.toggle("hidden", !logOpen);
  if (logOpen) {
    const pre = $("log-full");
    const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8;
    pre.textContent = logText(batch) || "暂无日志";
    if (atBottom) pre.scrollTop = pre.scrollHeight;
  }
}

function render() {
  if (!state || dragging) return;
  if (!selectedBatch()) selectedId = liveBatch()?.id || state.queue[0] || state.batches[0]?.id || "";
  renderHeader();
  renderSide();
  const batch = selectedBatch();
  $("empty").classList.toggle("hidden", Boolean(batch));
  $("view").classList.toggle("hidden", !batch);
  if (!batch) return;
  $("title").textContent = S.batchTitle(batch);
  $("title").title = S.batchTitle(batch);
  const meta = [`共 ${batch.tasks.length} 题`, `${shortDate(batch.createdAt)} 创建`, `间隔 ${batch.config.intervalSeconds} 秒`, `失败重试 ${batch.config.maxAttempts} 次`];
  $("meta").replaceChildren(...meta.map((text) => el("span", {}, text)));
  renderActions(batch);
  renderBanner(batch);
  renderProgress(batch);
  renderTabs(batch);
  renderRows(batch);
  renderLog(batch);
  if (detailTaskId && $("task-dialog").open) {
    const task = batch.tasks.find((item) => item.id === detailTaskId);
    if (task) fillDetail(task);
  }
}

/* ---------- 详情 ---------- */

function fillDetail(task) {
  $("detail-title").textContent = `${task.index + 1}. ${task.prompt}`;
  const meta = $("detail-meta");
  meta.replaceChildren(`${STATUS[task.status] || task.status}　尝试 ${task.attempts} 次`);
  if (task.conversationUrl) meta.append("　", el("a", { href: task.conversationUrl, target: "_blank", rel: "noreferrer" }, "打开豆包原对话"));
  $("detail-answer").textContent = task.answer || "暂无回答";
  $("detail-thinking").textContent = task.thinking || "未采集到页面可见的思考过程";
  const warning = [task.error, ...(task.warnings || [])].filter(Boolean).join("\n");
  $("detail-warning").textContent = warning;
  $("detail-warning").classList.toggle("hidden", !warning);
  $("source-count").textContent = `${task.sources?.length || 0} 条`;
  const list = $("detail-sources");
  list.replaceChildren();
  (task.sources || []).forEach((source, index) => {
    list.append(el("div", { className: "source" },
      el("span", { className: "i" }, String(index + 1).padStart(2, "0")),
      el("div", {},
        el("a", { href: source.url, target: "_blank", rel: "noreferrer", title: source.url }, source.title || source.url),
        el("span", { className: "u" }, source.url))));
  });
  if (!task.sources?.length) list.append(el("div", { className: "muted", style: "font-size:12.5px" }, "这次回答没有采集到信源链接"));
  $("detail-foot").classList.toggle("hidden", !["failed", "cancelled", "success", "partial"].includes(task.status));
}

function openDetail(taskId) {
  const task = selectedBatch()?.tasks.find((item) => item.id === taskId);
  if (!task) return;
  detailTaskId = taskId;
  fillDetail(task);
  if (!$("task-dialog").open) $("task-dialog").showModal();
}

/* ---------- 新建任务 ---------- */

function updateNewForm() {
  const raw = $("keywords").value;
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const keywords = S.parseKeywords(raw);
  const headers = lines.length - keywords.length;
  const dup = S.countDuplicates(keywords);
  const notes = [];
  if (dup) notes.push(`其中 ${dup} 条重复，会分别提问`);
  if (headers) notes.push("已跳过表头行");
  const line = $("countline");
  line.className = `countline ${keywords.length ? "" : "empty"}`;
  line.textContent = keywords.length ? `${keywords.length} 条${notes.length ? `，${notes.join("，")}` : ""}` : "还没有输入提示词";
  const busy = Boolean(liveBatch()) || state.queue.length > 0;
  $("submit-new").textContent = busy ? "加入队列" : "开始采集";
  $("submit-new").disabled = !keywords.length;
  $("new-note").textContent = busy ? `会排在第 ${state.queue.length + 1} 位，前面的任务跑完后自动开始。` : "";
}

function openNew() {
  const settings = state?.settings || {};
  $("interval").value = settings.intervalSeconds ?? 5;
  $("timeout").value = settings.timeoutSeconds ?? 300;
  $("attempts").value = settings.maxAttempts ?? 2;
  $("template").value = settings.template || "{keyword}";
  updateNewForm();
  $("new-dialog").showModal();
  $("keywords").focus();
}

async function submitNew() {
  const keywords = S.parseKeywords($("keywords").value);
  if (!keywords.length) return;
  $("submit-new").disabled = true;
  try {
    const result = await send("START_BATCH", {
      keywords: $("keywords").value,
      name: $("task-name").value,
      config: {
        template: $("template").value,
        intervalSeconds: Number($("interval").value),
        timeoutSeconds: Number($("timeout").value),
        maxAttempts: Number($("attempts").value),
      },
    });
    $("keywords").value = "";
    $("task-name").value = "";
    $("new-dialog").close();
    toast(result.queued ? `已加入队列，排第 ${result.position} 位` : "已开始采集");
    selectedId = result.batchId;
    localStorage.setItem("doubaoSelectedBatch", selectedId);
    await load();
  } catch (error) {
    toast(error.message);
  } finally {
    updateNewForm();
  }
}

/* ---------- 加载与事件 ---------- */

async function load() {
  try {
    state = await send("GET_STATE");
    render();
  } catch (error) {
    toast(error.message);
  }
}

document.querySelectorAll("[data-close]").forEach((node) => node.addEventListener("click", () => node.closest("dialog").close()));
document.querySelectorAll("dialog").forEach((dialog) => dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); }));
$("new-task").addEventListener("click", openNew);
$("empty-new").addEventListener("click", openNew);
$("add-queue").addEventListener("click", openNew);
$("keywords").addEventListener("input", updateNewForm);
$("keywords").addEventListener("keydown", (event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) submitNew(); });
$("submit-new").addEventListener("click", submitNew);
$("open-worker").addEventListener("click", () => run("OPEN_WORKER"));
$("search").addEventListener("input", () => { const batch = selectedBatch(); if (batch) renderRows(batch); });
$("log-toggle").addEventListener("click", () => { logOpen = !logOpen; const batch = selectedBatch(); if (batch) renderLog(batch); });
$("log-copy").addEventListener("click", async () => { await navigator.clipboard.writeText($("log-full").textContent || ""); toast("日志已复制"); });
$("retry-task").addEventListener("click", async () => {
  const batch = selectedBatch();
  if (!batch || !detailTaskId) return;
  $("task-dialog").close();
  await run("RETRY_TASK", { batchId: batch.id, taskId: detailTaskId }, (result) => (result?.queued ? "已排到队列最前面" : "开始重新采集这一题"));
});
document.querySelectorAll("[data-copy]").forEach((node) => node.addEventListener("click", async () => {
  const task = selectedBatch()?.tasks.find((item) => item.id === detailTaskId);
  if (!task) return;
  await navigator.clipboard.writeText(task[node.dataset.copy] || "");
  toast("已复制");
}));
$("open-settings").addEventListener("click", () => {
  $("set-notify").checked = state.settings.notifyEnabled;
  $("set-sound").checked = state.settings.soundEnabled;
  $("set-auto").checked = state.settings.autoResume;
  $("settings-dialog").showModal();
});
for (const [id, key] of [["set-notify", "notifyEnabled"], ["set-sound", "soundEnabled"], ["set-auto", "autoResume"]]) {
  $(id).addEventListener("change", () => run("UPDATE_SETTINGS", { settings: { [key]: $(id).checked } }, "已保存"));
}
$("test-alert").addEventListener("click", () => run("TEST_ALERT", {}, "已发送测试通知"));

chrome.storage.onChanged.addListener(() => load());
setInterval(() => { if (liveBatch()?.status === "running") render(); }, 30000);
function handleHash() {
  if (location.hash !== "#new") return;
  history.replaceState(null, "", location.pathname);
  if (!$("new-dialog").open) openNew();
}
window.addEventListener("hashchange", handleHash);
load().then(handleHash);
