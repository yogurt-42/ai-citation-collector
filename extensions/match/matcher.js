(() => {
  "use strict";

  const Urls = globalThis.CitationUrls;
  const USABLE_TASK_STATUSES = new Set(["success", "partial"]);

  function timestamp(value) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) {
      const numeric = Number(value);
      if (Number.isFinite(numeric)) return numeric;
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
  }

  async function mapLimit(items, limit, mapper) {
    const output = new Array(items.length);
    let cursor = 0;
    async function worker() {
      while (true) {
        const index = cursor;
        cursor += 1;
        if (index >= items.length) return;
        output[index] = await mapper(items[index], index);
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return output;
  }

  function evidenceComparator(left, right) {
    return timestamp(left.collectedAt) - timestamp(right.collectedAt)
      || left._batchOrder - right._batchOrder
      || left._taskOrder - right._taskOrder
      || left._sourceIndex - right._sourceIndex;
  }

  async function match(input) {
    const articles = Array.isArray(input?.articles) ? input.articles : [];
    const batches = Array.isArray(input?.batches) ? input.batches : [];
    const onProgress = typeof input?.onProgress === "function" ? input.onProgress : null;
    const articleIds = new Set();
    articles.forEach((article) => {
      const id = String(article?.articleId == null ? "" : article.articleId).trim();
      if (!id) throw new Error("存在空文章 ID，无法创建匹配结果");
      if (articleIds.has(id)) throw new Error(`存在重复文章 ID：${id}`);
      articleIds.add(id);
    });

    const references = [];
    const warnings = [];
    let totalTasks = 0;
    let usedTasks = 0;
    batches.forEach((item, batchOrder) => {
      const summary = item?.batch || item || {};
      const tasks = Array.isArray(item?.tasks) ? item.tasks : Array.isArray(summary.tasks) ? summary.tasks : [];
      totalTasks += tasks.length;
      tasks.forEach((task, taskPosition) => {
        if (!USABLE_TASK_STATUSES.has(task?.status)) return;
        usedTasks += 1;
        const seen = new Set();
        const sources = Array.isArray(task.sources) ? task.sources : [];
        sources.forEach((source, sourceIndex) => {
          const cleaned = Urls.clean(source?.url);
          if (!cleaned || seen.has(cleaned)) return;
          seen.add(cleaned);
          const taskIndex = Number.isFinite(task.index) ? task.index : taskPosition;
          const collectedAt = task.finishedAt || summary.finishedAt || summary.updatedAt || summary.createdAt || 0;
          references.push({
            batchId: String(summary.id || ""),
            batchName: String(summary.name || summary.title || summary.id || ""),
            taskId: String(task.id || ""),
            taskIndex,
            keyword: String(task.keyword || "").trim(),
            url: String(source.url == null ? "" : source.url),
            title: String(source.title || ""),
            platform: String(source.platform || ""),
            collectedAt,
            conversationUrl: String(task.conversationUrl || ""),
            _batchOrder: batchOrder,
            _taskOrder: taskIndex,
            _sourceIndex: sourceIndex,
          });
        });
      });
    });

    const total = articles.length + references.length;
    let current = 0;
    async function report() {
      if (!onProgress) return;
      await onProgress({
        phase: "matching",
        current,
        total,
        percent: total ? Math.round(current / total * 100) : 100,
      });
    }
    async function normalizeOne(value) {
      const normalized = await Urls.normalizeAsync(value);
      current += 1;
      await report();
      return normalized;
    }

    await report();
    const articleUrls = await mapLimit(articles, 4, (article) => normalizeOne(article.publishUrl));
    const referenceUrls = await mapLimit(references, 4, (reference) => normalizeOne(reference.url));
    const outputArticles = articles.map((article) => ({
      ...article,
      normalizedUrl: "",
      isCited: false,
      citationCount: 0,
      keywords: [],
      evidence: [],
      firstEvidence: null,
    }));
    const articlesByUrl = new Map();
    const keywordMaps = outputArticles.map(() => new Map());
    let shortLinkFailureCount = 0;

    outputArticles.forEach((article, index) => {
      const resolved = articleUrls[index];
      article.normalizedUrl = resolved.normalizedUrl || resolved.url || "";
      if (resolved.warning) {
        warnings.push(`文章 ${article.articleId}：${resolved.warning}`);
        if (resolved.shortLink && !resolved.resolved) shortLinkFailureCount += 1;
      }
      if (!article.normalizedUrl) {
        warnings.push(`文章 ${article.articleId} 的发布链接无效，未参与匹配：${article.publishUrl || ""}`);
        return;
      }
      if (!articlesByUrl.has(article.normalizedUrl)) articlesByUrl.set(article.normalizedUrl, []);
      articlesByUrl.get(article.normalizedUrl).push(index);
    });

    const uniqueLinks = new Set();
    references.forEach((reference, referenceIndex) => {
      const resolved = referenceUrls[referenceIndex];
      const normalizedUrl = resolved.normalizedUrl || resolved.url || "";
      if (resolved.warning) {
        warnings.push(`批次 ${reference.batchName || reference.batchId} 第 ${reference.taskIndex + 1} 题：${resolved.warning}`);
        if (resolved.shortLink && !resolved.resolved) shortLinkFailureCount += 1;
      }
      if (!normalizedUrl) {
        warnings.push(`批次 ${reference.batchName || reference.batchId} 第 ${reference.taskIndex + 1} 题存在无效参考链接：${reference.url}`);
        return;
      }
      uniqueLinks.add(normalizedUrl);
      const matched = articlesByUrl.get(normalizedUrl) || [];
      for (const articleIndex of matched) {
        const evidence = {
          batchId: reference.batchId,
          batchName: reference.batchName,
          taskId: reference.taskId,
          taskIndex: reference.taskIndex,
          keyword: reference.keyword,
          url: reference.url,
          normalizedUrl,
          title: reference.title,
          platform: reference.platform,
          collectedAt: reference.collectedAt,
          conversationUrl: reference.conversationUrl,
        };
        outputArticles[articleIndex].evidence.push({
          ...evidence,
          _batchOrder: reference._batchOrder,
          _taskOrder: reference._taskOrder,
          _sourceIndex: reference._sourceIndex,
        });
        const counts = keywordMaps[articleIndex];
        counts.set(reference.keyword, (counts.get(reference.keyword) || 0) + 1);
      }
    });

    outputArticles.forEach((article, index) => {
      article.evidence.sort(evidenceComparator);
      const orderedKeywords = [];
      const keywordSeen = new Set();
      for (const item of article.evidence) {
        if (keywordSeen.has(item.keyword)) continue;
        keywordSeen.add(item.keyword);
        orderedKeywords.push({ keyword: item.keyword, count: keywordMaps[index].get(item.keyword) || 0 });
      }
      article.keywords = orderedKeywords;
      article.citationCount = article.evidence.length;
      article.isCited = article.citationCount > 0;
      article.firstEvidence = article.evidence.length ? {
        batchId: article.evidence[0].batchId,
        batchName: article.evidence[0].batchName,
        taskId: article.evidence[0].taskId,
        taskIndex: article.evidence[0].taskIndex,
        keyword: article.evidence[0].keyword,
        url: article.evidence[0].url,
        normalizedUrl: article.evidence[0].normalizedUrl,
        title: article.evidence[0].title,
        platform: article.evidence[0].platform,
        collectedAt: article.evidence[0].collectedAt,
        conversationUrl: article.evidence[0].conversationUrl,
      } : null;
      article.evidence = article.evidence.map((item) => {
        const evidence = { ...item };
        delete evidence._batchOrder;
        delete evidence._taskOrder;
        delete evidence._sourceIndex;
        return evidence;
      });
    });

    const citedCount = outputArticles.filter((article) => article.isCited).length;
    return {
      articles: outputArticles,
      stats: {
        articleCount: outputArticles.length,
        citedCount,
        uncitedCount: outputArticles.length - citedCount,
        sourceBatchCount: batches.length,
        totalTasks,
        usedTasks,
        skippedTasks: totalTasks - usedTasks,
        referenceCount: references.length,
        uniqueLinkCount: uniqueLinks.size,
        shortLinkFailureCount,
      },
      warnings,
    };
  }

  globalThis.CitationMatcher = Object.freeze({ match, matchArticles: match });
})();
