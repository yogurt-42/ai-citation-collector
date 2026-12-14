(() => {
  "use strict";

  function safeFileName(name) {
    const cleaned = String(name || "匹配任务")
      .replace(/[\\/:*?"<>|\u0000-\u001F]/g, "_")
      .replace(/[. ]+$/g, "")
      .trim();
    return (cleaned || "匹配任务").slice(0, 120);
  }

  function citationCount(article) {
    if (Number.isFinite(article.citationCount)) return article.citationCount;
    return Array.isArray(article.evidence) ? article.evidence.length : 0;
  }

  async function exportJob(job) {
    if (!globalThis.XLSX) throw new Error("表格导出组件未加载，请重新打开页面");
    if (!job) throw new Error("没有可导出的匹配任务");

    const articles = Array.isArray(job.articles) ? job.articles : [];
    const articleRows = articles.map((article) => ({
      "文章ID": article.articleId || "",
      "文章标题": article.title || "",
      "发布时间": article.publishedAt || "",
      "是否被引用": article.isCited ? "是" : "否",
      "发布链接": article.publishUrl || "",
      "被引用次数": citationCount(article),
    }));
    const keywordRows = [];
    for (const article of articles) {
      if (!article.isCited) continue;
      for (const keyword of Array.isArray(article.keywords) ? article.keywords : []) {
        keywordRows.push({
          "文章ID": article.articleId || "",
          "文章标题": article.title || "",
          "命中关键词": keyword.keyword || "",
          "命中次数": Number.isFinite(keyword.count) ? keyword.count : 0,
        });
      }
    }

    const workbook = globalThis.XLSX.utils.book_new();
    const articleSheet = globalThis.XLSX.utils.json_to_sheet(articleRows, {
      header: ["文章ID", "文章标题", "发布时间", "是否被引用", "发布链接", "被引用次数"],
    });
    const keywordSheet = globalThis.XLSX.utils.json_to_sheet(keywordRows, {
      header: ["文章ID", "文章标题", "命中关键词", "命中次数"],
    });
    articleSheet["!cols"] = [{ wch: 20 }, { wch: 48 }, { wch: 22 }, { wch: 12 }, { wch: 60 }, { wch: 12 }];
    keywordSheet["!cols"] = [{ wch: 20 }, { wch: 48 }, { wch: 28 }, { wch: 12 }];
    globalThis.XLSX.utils.book_append_sheet(workbook, articleSheet, "文章引用检测");
    globalThis.XLSX.utils.book_append_sheet(workbook, keywordSheet, "引用关键词明细");

    const bytes = globalThis.XLSX.write(workbook, { type: "array", bookType: "xlsx", compression: true });
    const blob = new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const url = URL.createObjectURL(blob);
    try {
      return await chrome.downloads.download({
        url,
        filename: `${safeFileName(job.name)}_引用检测.xlsx`,
        saveAs: false,
        conflictAction: "uniquify",
      });
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
  }

  globalThis.CitationExporter = Object.freeze({ exportJob });
})();
