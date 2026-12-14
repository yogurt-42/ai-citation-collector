(() => {
  "use strict";

  const Store = globalThis.DoubaoStore;
  const Shared = globalThis.DoubaoShared;
  const runners = new Map();

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function initialStats(articleCount) {
    return {
      articleCount,
      citedCount: 0,
      uncitedCount: articleCount,
      sourceBatchCount: 0,
      totalTasks: 0,
      usedTasks: 0,
      skippedTasks: 0,
      referenceCount: 0,
      uniqueLinkCount: 0,
      shortLinkFailureCount: 0,
    };
  }

  function unmatchedArticles(articles) {
    return articles.map((article) => ({
      ...clone(article),
      normalizedUrl: "",
      isCited: false,
      citationCount: 0,
      keywords: [],
      evidence: [],
      firstEvidence: null,
    }));
  }

  async function createProject(message) {
    if (!Array.isArray(message.articles)) throw new Error("文章数据格式无效");
    const sourceArticles = clone(message.articles);
    const fileName = String(message.fileName || "").trim();
    const now = Date.now();
    const project = {
      id: Shared.createId("project"),
      name: String(message.name || "").trim() || fileName || `文章项目 ${new Date(now).toLocaleString("zh-CN", { hour12: false })}`,
      fileName,
      createdAt: now,
      totalRows: Math.max(0, Number(message.totalRows ?? sourceArticles.length) || 0),
      skippedCount: Math.max(0, Number(message.skippedCount) || 0),
      sourceArticles,
      articles: unmatchedArticles(sourceArticles),
      stats: initialStats(sourceArticles.length),
      warnings: [],
      matchStatus: "idle",
      matchError: "",
      lastMatchedAt: 0,
    };
    await Store.updateState((state) => {
      state.projects.unshift(project);
    });
    schedule(project.id);
    return { projectId: project.id };
  }

  function schedule(projectId) {
    if (!projectId) return;
    let runner = runners.get(projectId);
    if (!runner) {
      runner = { running: false, queued: false, dirty: false, cancelled: false };
      runners.set(projectId, runner);
    }
    if (runner.cancelled) return;
    if (runner.running) {
      runner.dirty = true;
      return;
    }
    if (runner.queued) return;
    runner.queued = true;
    Promise.resolve().then(() => run(projectId, runner)).catch(() => {});
  }

  function scheduleAll(projects) {
    (Array.isArray(projects) ? projects : []).forEach((project) => schedule(project.id));
  }

  function cancel(projectId) {
    const runner = runners.get(projectId);
    if (!runner) return;
    runner.cancelled = true;
    runner.dirty = false;
    runners.delete(projectId);
  }

  async function run(projectId, runner) {
    if (runner.cancelled) return;
    runner.queued = false;
    runner.running = true;
    try {
      const input = await Store.updateState((state) => {
        const project = Store.getProject(state, projectId);
        if (!project) return null;
        project.matchStatus = "matching";
        project.matchError = "";
        const batches = state.batches
          .filter((batch) => batch.projectId === projectId)
          .map((batch) => {
            const { tasks, ...summary } = batch;
            return { batch: clone(summary), tasks: clone(Array.isArray(tasks) ? tasks : []) };
          });
        return { articles: clone(project.sourceArticles || []), batches };
      });
      if (!input || runner.cancelled) return;
      if (!globalThis.CitationMatcher?.match) throw new Error("引用匹配组件未加载");
      const result = await globalThis.CitationMatcher.match({
        articles: input.articles,
        batches: input.batches,
      });
      await Store.updateState((state) => {
        const project = Store.getProject(state, projectId);
        if (!project || runner.cancelled) return;
        project.articles = result.articles;
        project.stats = { ...result.stats, sourceBatchCount: input.batches.length };
        project.warnings = result.warnings;
        project.matchStatus = "completed";
        project.matchError = "";
        project.lastMatchedAt = Date.now();
      });
    } catch (error) {
      await Store.updateState((state) => {
        const project = Store.getProject(state, projectId);
        if (!project || runner.cancelled) return;
        project.matchStatus = "failed";
        project.matchError = error?.message || String(error);
      }).catch(() => {});
    } finally {
      runner.running = false;
      if (!runner.cancelled && runner.dirty) {
        runner.dirty = false;
        schedule(projectId);
      }
    }
  }

  globalThis.ProjectMatcher = Object.freeze({ createProject, schedule, scheduleAll, cancel });
})();
