(() => {
  "use strict";

  const REQUIRED_HEADERS = ["文章ID", "文章标题", "发布状态", "发布时间", "发布链接"];
  const SUPPORTED_EXTENSIONS = new Set(["xlsx", "csv", "tsv"]);

  function assertXlsx() {
    if (!globalThis.XLSX) throw new Error("表格解析组件未加载，请重新打开页面");
  }

  function pad(value) {
    return String(value).padStart(2, "0");
  }

  function formatDateParts(year, month, day, hour = 0, minute = 0, second = 0) {
    const date = `${String(year).padStart(4, "0")}-${pad(month)}-${pad(day)}`;
    return hour || minute || second ? `${date} ${pad(hour)}:${pad(minute)}:${pad(second)}` : date;
  }

  function formatDate(value) {
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) return "";
    return formatDateParts(
      value.getFullYear(),
      value.getMonth() + 1,
      value.getDate(),
      value.getHours(),
      value.getMinutes(),
      value.getSeconds(),
    );
  }

  function formatExcelDate(value) {
    const parts = globalThis.XLSX.SSF.parse_date_code(value);
    if (!parts || !parts.y || !parts.m || !parts.d) return String(value);
    return formatDateParts(parts.y, parts.m, parts.d, parts.H, parts.M, Math.floor(parts.S));
  }

  function cellText(value, isPublishTime = false) {
    if (value == null) return "";
    if (value instanceof Date) return formatDate(value);
    if (isPublishTime && typeof value === "number" && Number.isFinite(value)) return formatExcelDate(value);
    return String(value).trim();
  }

  function decodeText(buffer) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer).replace(/^\uFEFF/, "");
    } catch {
      return new TextDecoder("gb18030").decode(buffer).replace(/^\uFEFF/, "");
    }
  }

  function validatePublishUrl(value, rowNumber) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`第 ${rowNumber} 行的发布链接不是有效的绝对链接`);
    }
    if (!["http:", "https:"].includes(url.protocol)) {
      throw new Error(`第 ${rowNumber} 行的发布链接仅支持 http 或 https`);
    }
    return value;
  }

  async function parseFile(file) {
    assertXlsx();
    if (!file) throw new Error("请选择文章表格");
    const fileName = file.name || "文章表格";
    const extension = fileName.includes(".") ? fileName.split(".").pop().toLowerCase() : "";
    if (!SUPPORTED_EXTENSIONS.has(extension)) throw new Error("仅支持 xlsx、csv、tsv 文件");

    const buffer = await file.arrayBuffer();
    const workbook = extension === "xlsx"
      ? globalThis.XLSX.read(buffer, { type: "array", cellDates: true })
      : globalThis.XLSX.read(decodeText(buffer), { type: "string", cellDates: true });
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) throw new Error("文件中没有可读取的工作表");
    const rows = globalThis.XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
      header: 1,
      defval: "",
      raw: true,
      blankrows: false,
    });
    if (!rows.length) throw new Error("第一张工作表为空");

    const headers = rows[0].map((value) => cellText(value));
    const indices = Object.fromEntries(REQUIRED_HEADERS.map((header) => [header, headers.indexOf(header)]));
    const missing = REQUIRED_HEADERS.filter((header) => indices[header] < 0);
    if (missing.length) throw new Error(`第一张工作表缺少必需表头：${missing.join("、")}`);

    const articles = [];
    const articleIds = new Set();
    let totalRows = 0;
    let skippedCount = 0;

    for (let index = 1; index < rows.length; index += 1) {
      const row = rows[index];
      if (!row.some((value) => cellText(value) !== "")) continue;
      totalRows += 1;
      const status = cellText(row[indices["发布状态"]]);
      const rawUrl = cellText(row[indices["发布链接"]]);
      if (status !== "发布成功" || !rawUrl) {
        skippedCount += 1;
        continue;
      }

      const articleId = cellText(row[indices["文章ID"]]);
      if (articleIds.has(articleId)) throw new Error(`第 ${index + 1} 行存在重复文章ID：${articleId || "（空）"}`);
      articleIds.add(articleId);
      articles.push({
        articleId,
        title: cellText(row[indices["文章标题"]]),
        publishedAt: cellText(row[indices["发布时间"]], true),
        publishUrl: validatePublishUrl(rawUrl, index + 1),
      });
    }

    return { articles, fileName, skippedCount, totalRows };
  }

  globalThis.ArticleImport = Object.freeze({ parseFile });
})();
