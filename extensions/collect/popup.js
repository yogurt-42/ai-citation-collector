const $ = (id) => document.getElementById(id);
const S = globalThis.DoubaoShared;
let state = null;

async function send(type, payload = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...payload });
  if (!response?.ok) throw new Error(response?.error || "操作失败");
  return response.result;
}

async function openDashboard(hash = "") {
  const base = chrome.runtime.getURL("dashboard.html");
  const url = `${base}${hash}`;
  const [tab] = await chrome.tabs.query({ url: `${base}*` });
  if (tab?.id) {
    await chrome.tabs.update(tab.id, { active: true, url });
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  } else {
    await chrome.tabs.create({ url });
  }
  window.close();
}

function render() {
  const live = state.batches.find((batch) => batch.id === state.activeBatchId && ["running", "paused"].includes(batch.status));
  const queue = state.queue.map((id) => state.batches.find((batch) => batch.id === id)).filter(Boolean);

  const ws = $("worker-state");
  ws.className = "worker-state";
  let wsText = "空闲";
  if (live?.needsAttention) { ws.className += " warn"; wsText = "需要你处理"; }
  else if (live?.status === "running") { ws.className += " on"; wsText = "后台运行中"; }
  else if (live?.status === "paused") wsText = "已暂停";
  ws.querySelector("span").textContent = wsText;

  $("p-empty").classList.toggle("hidden", Boolean(live));
  $("p-live").classList.toggle("hidden", !live);
  $("p-toggle").classList.add("hidden");

  if (live) {
    const total = live.tasks.length;
    const finished = live.tasks.filter((task) => S.FINISHED.includes(task.status)).length;
    $("p-done").textContent = finished;
    $("p-total").textContent = `/ ${total}`;
    $("p-bar").className = `p-bar ${live.status === "paused" ? "paused" : ""}`;
    $("p-bar-fill").style.width = `${total ? (finished / total) * 100 : 0}%`;
    $("p-title").textContent = S.batchTitle(live);
    $("p-title").title = S.batchTitle(live);
    const eta = live.status === "running" ? S.estimateRemaining(live) : null;
    const meta = $("p-meta");
    meta.className = "p-meta";
    if (live.needsAttention) {
      meta.className = "p-meta warn";
      meta.textContent = "已暂停，等你处理";
    } else if (live.status === "paused") {
      meta.textContent = "已暂停";
    } else {
      meta.textContent = eta == null ? "采集中" : `约剩 ${S.formatDuration(eta)}`;
    }

    const banner = $("p-banner");
    banner.classList.toggle("hidden", !live.needsAttention);
    if (live.needsAttention) {
      const auth = live.attentionType === "AUTH_REQUIRED";
      $("p-banner-title").textContent = auth ? "豆包需要登录" : "豆包要求安全验证";
      $("p-banner-text").textContent = state.settings.autoResume && !live.autoResumeBlocked
        ? (auth ? "登录后会自动继续。" : "完成验证后会自动继续。")
        : (auth ? "登录后点“我已登录”。" : "完成验证后点“我已完成验证”。");
      $("p-resolved").textContent = auth ? "我已登录" : "我已完成验证";
      $("p-verify").onclick = () => action("OPEN_WORKER", {}, true);
      $("p-resolved").onclick = () => action("HUMAN_RESOLVED", { batchId: live.id });
    } else {
      const toggle = $("p-toggle");
      toggle.classList.remove("hidden");
      if (live.status === "running") {
        toggle.textContent = "暂停";
        toggle.onclick = () => action("PAUSE_BATCH", { batchId: live.id });
      } else {
        toggle.textContent = "继续";
        toggle.onclick = () => action("RESUME_BATCH", { batchId: live.id });
      }
    }
  }

  const q = $("p-queue");
  q.classList.toggle("hidden", !queue.length);
  if (queue.length) {
    q.replaceChildren(`排队中 ${queue.length} 个`, document.createElement("br"));
    const next = document.createElement("div");
    next.className = "clamp";
    next.textContent = `下一个：${S.batchTitle(queue[0])}`;
    q.append(next);
  }
  $("p-new").parentElement.style.gridTemplateColumns = $("p-toggle").classList.contains("hidden") ? "1fr" : "1fr 1fr";
}

async function action(type, payload = {}, close = false) {
  try {
    await send(type, payload);
    if (close) window.close();
    else await load();
  } catch (error) {
    $("p-meta").className = "p-meta warn";
    $("p-meta").textContent = error.message;
  }
}

async function load() {
  state = await send("GET_STATE");
  render();
}

$("p-new").addEventListener("click", () => openDashboard("#new"));
$("p-open").addEventListener("click", () => openDashboard());
chrome.storage.onChanged.addListener(() => load());
load();
