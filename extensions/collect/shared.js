(() => {
  const clean = (value) => String(value || "").replace(/\r\n?/g, "\n").trim();

  const HEADER_LINE = /^(关键词|关键字|提示词|keyword|prompt)$/i;

  // 每行一条，保留原顺序和重复项；只跳过空行和从表格粘贴带进来的表头
  function parseKeywords(text) {
    return String(text || "").split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !HEADER_LINE.test(line));
  }

  function countDuplicates(keywords) {
    const seen = new Set();
    let duplicates = 0;
    for (const keyword of keywords) {
      const key = keyword.toLocaleLowerCase();
      if (seen.has(key)) duplicates += 1;
      else seen.add(key);
    }
    return duplicates;
  }

  function buildPrompt(template, keyword) {
    const pattern = String(template || "{keyword}");
    return pattern.split("{keyword}").join(keyword).trim();
  }

  function normalizeSourceUrl(value, base = "https://www.doubao.com/chat/") {
    try {
      let url = new URL(String(value || "").trim(), base);
      const host = url.hostname.toLowerCase();
      if (host === "doubao.com" || host.endsWith(".doubao.com")) {
        for (const key of ["url", "target", "target_url", "redirect_url"]) {
          const candidate = url.searchParams.get(key);
          if (!candidate) continue;
          try {
            if (/^https?:\/\//i.test(candidate)) {
              url = new URL(candidate);
              break;
            }
          } catch {}
        }
      }
      if (!/^https?:$/.test(url.protocol) || !url.hostname) return "";
      const finalHost = url.hostname.toLowerCase();
      if (finalHost === "doubao.com" || finalHost.endsWith(".doubao.com")) return "";
      if (finalHost === "byteimg.com" || finalHost.endsWith(".byteimg.com")) return "";
      url.hash = "";
      return url.href;
    } catch {
      return "";
    }
  }

  function extractEventSources(events) {
    const rows = [];
    const urlKeys = new Set(["url", "href", "link", "source_url", "web_url", "reference_url", "site_url", "page_url"]);
    const titleKeys = ["title", "name", "source_name", "site_name", "display_title"];
    function visit(value, inheritedTitle = "") {
      if (Array.isArray(value)) {
        value.forEach((item) => visit(item, inheritedTitle));
        return;
      }
      if (!value || typeof value !== "object") return;
      const title = titleKeys.map((key) => value[key]).find((item) => typeof item === "string" && item.trim())?.trim() || inheritedTitle;
      for (const [key, item] of Object.entries(value)) {
        if (urlKeys.has(key.toLowerCase()) && typeof item === "string" && /^https?:\/\//i.test(item.trim())) {
          rows.push({ title, url: item });
        } else if (item && typeof item === "object") {
          visit(item, title);
        }
      }
    }
    visit(events);
    const output = [];
    const seen = new Set();
    for (const row of rows) {
      const url = normalizeSourceUrl(row.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      output.push({ title: clean(row.title), url });
    }
    return output;
  }


  const FINISHED = ["success", "partial", "failed", "cancelled"];
  const SUCCESS = ["success", "partial"];

  function batchTitle(batch) {
    if (batch?.name) return batch.name;
    return batch?.tasks?.[0]?.keyword || "空任务";
  }

  // 把采集脚本上报的阶段归到界面上的 5 个步骤
  const STEP_NAMES = ["新对话", "已提问", "等待回答", "提取信源", "保存"];
  function phaseStep(task) {
    const phase = String(task?.phase || "");
    if (["pending", "preparing", "recovering", "composer_ready"].includes(phase)) return 0;
    if (["fresh_chat", "capture_ready", "input_filled", "submitting", "sent"].includes(phase)) return 1;
    if (["confirmed", "waiting"].includes(phase)) return 2;
    if (phase === "extracted" || phase === "success") return 4;
    if (phase === "answer_ready" || phase === "expanding" || phase === "extracting" || phase.startsWith("reference")) return 3;
    return task?.promptSent ? 3 : 0;
  }

  // 用本任务已完成题目的平均耗时估算剩余时间（毫秒）；样本不足时返回 null
  function estimateRemaining(batch) {
    const done = batch.tasks.filter((task) => SUCCESS.includes(task.status) && task.startedAt && task.finishedAt);
    if (!done.length) return null;
    const avg = done.reduce((sum, task) => sum + (task.finishedAt - task.startedAt), 0) / done.length;
    const per = avg + (batch.config?.intervalSeconds || 0) * 1000;
    const left = batch.tasks.filter((task) => ["pending", "running"].includes(task.status)).length;
    return left * per;
  }

  function formatDuration(ms) {
    if (ms == null) return "";
    const minutes = Math.max(1, Math.round(ms / 60000));
    if (minutes < 60) return `${minutes} 分钟`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
  }

  /* ---------- ZIP（无压缩，UTF-8 文件名，不依赖第三方库） ---------- */
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function dosDateTime(date) {
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
    const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { time, day };
  }

  // entries: [{ path, content }]，content 为字符串；txt 文件自动加 BOM，方便 Windows 记事本识别中文
  function buildZip(entries, date = new Date()) {
    const encoder = new TextEncoder();
    const { time, day } = dosDateTime(date);
    const chunks = [];
    const central = [];
    let offset = 0;
    for (const entry of entries) {
      const name = encoder.encode(entry.path);
      const text = /\.txt$/i.test(entry.path) ? `﻿${entry.content}` : entry.content;
      const data = encoder.encode(text);
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034B50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true);
      local.setUint16(8, 0, true);
      local.setUint16(10, time, true);
      local.setUint16(12, day, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      local.setUint16(28, 0, true);
      chunks.push(new Uint8Array(local.buffer), name, data);
      const head = new DataView(new ArrayBuffer(46));
      head.setUint32(0, 0x02014B50, true);
      head.setUint16(4, 20, true);
      head.setUint16(6, 20, true);
      head.setUint16(8, 0x0800, true);
      head.setUint16(10, 0, true);
      head.setUint16(12, time, true);
      head.setUint16(14, day, true);
      head.setUint32(16, crc, true);
      head.setUint32(20, data.length, true);
      head.setUint32(24, data.length, true);
      head.setUint16(28, name.length, true);
      head.setUint32(42, offset, true);
      central.push(new Uint8Array(head.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const centralSize = central.reduce((sum, part) => sum + part.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054B50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    const parts = [...chunks, ...central, new Uint8Array(end.buffer)];
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const output = new Uint8Array(total);
    let cursor = 0;
    for (const part of parts) {
      output.set(part, cursor);
      cursor += part.length;
    }
    return output;
  }

  function zipFilename(batch) {
    const date = new Date(batch.createdAt || Date.now());
    const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
    const count = batch.tasks.length > 1 ? `_等${batch.tasks.length}题` : "";
    return `${safeFilename(batchTitle(batch)).slice(0, 60)}${count}_${stamp}.zip`;
  }

  function createId(prefix = "id") {
    const id = globalThis.crypto?.randomUUID?.()
      || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    return `${prefix}-${id}`;
  }

  function safeFilename(value) {
    const cleaned = String(value || "doubao-results")
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
      .replace(/[. ]+$/g, "")
      .slice(0, 100);
    return cleaned || "untitled";
  }

  function buildTxtEntries(batch) {
    const root = zipFilename(batch).replace(/\.zip$/, "");
    const entries = [];
    for (const task of batch.tasks) {
      if (!SUCCESS.includes(task.status) && !task.answer) continue;
      const folder = `${root}/${String(task.index + 1).padStart(3, "0")}_${safeFilename(task.keyword).slice(0, 50)}`;
      const sources = task.sources || [];
      const sourceText = sources.length
        ? `信源数量：${sources.length}\n\n${sources.map((source, index) => `REF-${String(index + 1).padStart(3, "0")}\n标题：${source.title}\n链接：${source.url}`).join("\n\n")}`
        : "未采集到信源链接";
      entries.push(
        { path: `${folder}/01_思考过程.txt`, content: task.thinking || "未采集到思考过程" },
        { path: `${folder}/02_信源.txt`, content: sourceText },
        { path: `${folder}/03_最终回答.txt`, content: task.answer || "未采集到最终回答" },
      );
    }
    const logs = (batch.logs || []).map((log) => {
      const task = batch.tasks.find((item) => item.id === log.taskId);
      const time = new Date(log.time).toLocaleString("zh-CN", { hour12: false });
      return `[${time}] [${String(log.level).toUpperCase()}] [${log.phase}]${task ? ` [第${task.index + 1}题]` : ""} ${log.message}`;
    }).join("\r\n");
    entries.push({ path: `${root}/运行日志.txt`, content: logs || "暂无运行日志" });
    return entries;
  }

  const api = {
    clean, parseKeywords, countDuplicates, buildPrompt, normalizeSourceUrl, extractEventSources, createId, safeFilename, buildTxtEntries,
    FINISHED, SUCCESS, STEP_NAMES, batchTitle, phaseStep, estimateRemaining, formatDuration, crc32, buildZip, zipFilename,
  };
  globalThis.DoubaoShared = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
