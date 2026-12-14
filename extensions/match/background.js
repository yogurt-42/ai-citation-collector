importScripts("store.js", "url-normalizer.js", "matcher.js", "collector-client.js");

const Store = globalThis.CitationStore;
const Urls = globalThis.CitationUrls;
const Matcher = globalThis.CitationMatcher;
const Collector = globalThis.CollectorClient;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createId() {
  if (globalThis.crypto?.randomUUID) return `match_${crypto.randomUUID()}`;
  return `match_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function initialStats(articles, sourceBatches) {
  return {
    articleCount: articles.length,
    citedCount: 0,
    uncitedCount: articles.length,
    sourceBatchCount: sourceBatches.length,
    totalTasks: sourceBatches.reduce((sum, batch) => sum + (Number(batch.total) || 0), 0),
    usedTasks: 0,
    skippedTasks: 0,
    referenceCount: 0,
    uniqueLinkCount: 0,
    shortLinkFailureCount: 0,
  };
}

function defaultName(fileName) {
  const suppliedFileName = String(fileName || "").trim();
  if (suppliedFileName) return suppliedFileName;
  return `引用匹配 ${new Date().toLocaleString("zh-CN", { hour12: false })}`;
}

async function updateJob(jobId, updater) {
  return Store.updateState((state) => {
    const job = Store.findJob(state, jobId);
    if (!job) return false;
    updater(job);
    return true;
  });
}

async function runMatch(job, inputArticles, sourceBatches) {
  try {
    const batches = [];
    for (let index = 0; index < sourceBatches.length; index += 1) {
      const selected = sourceBatches[index];
      await updateJob(job.id, (current) => {
        current.phase = "reading";
        current.progress = {
          current: index,
          total: sourceBatches.length,
          percent: Math.round(index / sourceBatches.length * 50),
          message: `正在读取批次 ${index + 1}/${sourceBatches.length}：${selected.title || selected.name || selected.id}`,
        };
      });
      const batch = await Collector.getBatch(selected.id, selected.updatedAt);
      batches.push(batch);
      await updateJob(job.id, (current) => {
        current.progress = {
          current: index + 1,
          total: sourceBatches.length,
          percent: Math.round((index + 1) / sourceBatches.length * 50),
          message: `已读取批次 ${index + 1}/${sourceBatches.length}`,
        };
      });
    }
    await updateJob(job.id, (current) => {
      current.phase = "matching";
      current.progress = { current: 0, total: 0, percent: 50, message: "正在规范化链接并匹配证据" };
    });
    const result = await Matcher.match({
      articles: inputArticles,
      batches,
      onProgress: (progress) => updateJob(job.id, (current) => {
        current.phase = "matching";
        current.progress = {
          current: progress.current,
          total: progress.total,
          percent: Math.min(99, 50 + Math.round(progress.percent / 2)),
          message: `正在匹配 ${progress.current}/${progress.total} 条链接`,
        };
      }),
    });
    await updateJob(job.id, (current) => {
      current.status = "completed";
      current.phase = "completed";
      current.finishedAt = Date.now();
      current.error = "";
      current.articles = result.articles;
      current.stats = result.stats;
      current.warnings = result.warnings;
      current.progress = {
        current: current.progress.total,
        total: current.progress.total,
        percent: 100,
        message: "匹配完成",
      };
    });
  } catch (error) {
    await updateJob(job.id, (current) => {
      current.status = "failed";
      current.phase = "failed";
      current.finishedAt = Date.now();
      current.error = error?.message || String(error);
      current.progress = { ...current.progress, message: "匹配失败" };
    });
  }
  return { jobId: job.id };
}

async function createMatch(message) {
  if (!Array.isArray(message.articles) || !message.articles.length) throw new Error("请至少提供一篇文章");
  if (!Array.isArray(message.sourceBatches) || !message.sourceBatches.length) throw new Error("请至少选择一个来源批次");
  const inputArticles = clone(message.articles);
  const sourceBatches = clone(message.sourceBatches);
  const batchIds = new Set();
  for (const batch of sourceBatches) {
    if (!batch?.id || batch.status !== "completed") throw new Error("来源批次必须处于已完成状态");
    if (batchIds.has(batch.id)) throw new Error(`重复选择了来源批次：${batch.title || batch.name || batch.id}`);
    batchIds.add(batch.id);
  }
  const now = Date.now();
  const job = {
    id: createId(),
    name: String(message.name || "").trim() || defaultName(message.fileName),
    createdAt: now,
    finishedAt: 0,
    status: "running",
    phase: "connecting",
    progress: { current: 0, total: sourceBatches.length, percent: 0, message: "正在连接采集扩展" },
    error: "",
    fileName: String(message.fileName || ""),
    sourceBatches,
    articles: inputArticles,
    stats: initialStats(inputArticles, sourceBatches),
    warnings: [],
  };
  await Store.updateState((state) => {
    state.jobs.unshift(job);
  });
  return runMatch(job, inputArticles, sourceBatches);
}

async function handleCommand(message) {
  if (message.type === "GET_STATE") return Store.loadState();
  if (message.type === "CHECK_COLLECTOR") {
    try {
      const collector = await Collector.discover();
      return {
        connected: true,
        message: `已连接 ${collector.name} ${collector.version}`.trim(),
        collector,
      };
    } catch (error) {
      return { connected: false, message: error?.message || String(error) };
    }
  }
  if (message.type === "LIST_SOURCE_BATCHES") {
    const batches = await Collector.listBatches();
    return batches.filter((batch) => batch.status === "completed").map((batch) => ({ ...batch }));
  }
  if (message.type === "CREATE_MATCH") return createMatch(message);
  if (message.type === "DELETE_MATCH") {
    if (!message.jobId) throw new Error("缺少匹配任务 ID");
    return { deleted: await Store.deleteJob(message.jobId) };
  }
  throw new Error("未知操作");
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message?.type) return false;
  handleCommand(message).then((result) => sendResponse({ ok: true, result })).catch((error) => {
    sendResponse({ ok: false, error: error?.message || String(error) });
  });
  return true;
});
