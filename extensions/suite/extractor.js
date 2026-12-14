(() => {
  const S = globalThis.DoubaoSelectors;
  const Shared = globalThis.DoubaoShared;
  const tidy = (value) => String(value || "").replace(/\n{3,}/g, "\n\n").trim();
  const oneLine = (value) => tidy(value).replace(/\s+/g, " ");

  function unique(selectors, root = document) {
    const nodes = new Set();
    for (const selector of selectors) {
      try {
        root.querySelectorAll(selector).forEach((node) => nodes.add(node));
      } catch {}
    }
    return [...nodes];
  }

  function visible(node) {
    if (!node) return false;
    const style = getComputedStyle(node);
    const box = node.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" && box.width > 0 && box.height > 0;
  }

  function composer() {
    return unique(S.composer).find(visible) || null;
  }

  function composerValue(node = composer()) {
    if (!node) return "";
    return node.isContentEditable || node.contentEditable === "true" ? node.innerText || "" : node.value || "";
  }

  function userMessages() {
    return unique(S.user).filter((node) => visible(node));
  }

  function userText(node) {
    return tidy(node?.innerText || "").replace(/\n(?:复制|编辑|重新发送|删除)\s*$/g, "").trim();
  }

  function promptSeen(prompt) {
    const expected = oneLine(prompt);
    const last = oneLine(userText(userMessages().at(-1)));
    return Boolean(last && expected && (last === expected || last.includes(expected) || expected.includes(last)));
  }

  function assistantMessages() {
    const primary = unique(S.assistantPrimary).filter((node) => visible(node));
    if (primary.length) return primary;
    const fallback = unique(S.assistantFallback).filter((node) => (
      visible(node)
      && !node.classList.contains("justify-end")
      && !node.closest('[data-testid="send_message"],[data-message-role="user"],[data-role="user"]')
      && !node.querySelector(S.references.join(","))
    ));
    return fallback.filter((node) => !fallback.some((other) => other !== node && other.contains(node)));
  }

  function answerBody(holder) {
    if (!holder) return null;
    for (const selector of S.answerBody) {
      const all = holder.querySelectorAll(selector);
      if (all.length) return all[all.length - 1];
    }
    return holder;
  }

  function generationState() {
    const buttons = unique(S.send);
    const loading = buttons.some((button) => {
      const label = `${button.getAttribute("aria-label") || ""} ${button.innerText || ""}`;
      return button.getAttribute("data-loading") === "true"
        || button.getAttribute("aria-busy") === "true"
        || /停止|生成中/.test(label);
    });
    const holder = assistantMessages().at(-1);
    const actionReady = Boolean(holder) && [...holder.querySelectorAll('button,[role="button"]')].some((button) => (
      /重新生成/.test(`${button.getAttribute("aria-label") || ""} ${button.textContent || ""}`) && visible(button)
    ));
    return { loading, actionReady };
  }

  function answerSnapshot(prompt, baselineAnswers, capture) {
    const messages = assistantMessages();
    const holder = messages.at(-1);
    const body = answerBody(holder);
    return {
      ...generationState(),
      answer: tidy(body?.innerText || ""),
      answerCount: messages.length,
      promptSeen: promptSeen(prompt),
      currentTurn: messages.length > baselineAnswers && (promptSeen(prompt) || capture.matched),
      referenceReady: S.summaryPattern.test(document.body?.innerText || ""),
    };
  }

  function chipLike(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.tagName === "SUP") return true;
    const className = String(node.className || "");
    if (/cite|chip|spacing-/i.test(className)) return true;
    if (node.tagName !== "SPAN") return false;
    const text = (node.textContent || "").trim();
    if (/^[a-z0-9.-]+\.{2,4}$/i.test(text)) return true;
    if (!text || text.length > 20 || /[，。、：；！？（）《》,.;:?!]/.test(text)) return false;
    const flank = (sibling) => sibling && /spacing-/.test(String(sibling.className || ""));
    return text.length <= 8 && (flank(node.previousElementSibling) || flank(node.nextElementSibling));
  }

  function blockText(node) {
    let output = "";
    function walk(parent) {
      for (const child of parent.childNodes) {
        if (child.nodeType === 3) {
          output += child.textContent;
          continue;
        }
        if (child.nodeType !== 1) continue;
        if (/^(UL|OL|SCRIPT|STYLE|BUTTON|NAV)$/.test(child.tagName) || chipLike(child)) continue;
        if (child.matches?.(S.references.join(","))) continue;
        if (child.tagName === "BR") {
          output += "\n";
          continue;
        }
        const block = /^(DIV|P|BLOCKQUOTE|SECTION|ARTICLE)$/.test(child.tagName);
        if (block && output && !output.endsWith("\n")) output += "\n";
        walk(child);
        if (block && !output.endsWith("\n")) output += "\n";
      }
    }
    walk(node);
    return output.replace(/[^\S\n]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  }

  function toMarkdown(root) {
    if (!root) return "";
    let markdown = "";
    function renderList(list, indent = 0) {
      let order = 1;
      for (const item of list.children) {
        if (item.tagName !== "LI") continue;
        const text = blockText(item).replace(/\s*\n\s*/g, " ");
        if (text) markdown += `${"  ".repeat(indent)}${list.tagName === "OL" ? `${order}.` : "*"} ${text}\n`;
        order += 1;
        const nested = [];
        function findLists(node) {
          for (const child of node.children) {
            if (/^(UL|OL)$/.test(child.tagName)) nested.push(child);
            else if (child.tagName !== "LI") findLists(child);
          }
        }
        findLists(item);
        nested.forEach((child) => renderList(child, indent + 1));
      }
    }
    function visit(parent) {
      for (const child of parent.children) {
        const tag = child.tagName;
        if (child.matches(S.references.join(","))) continue;
        if (/^H[1-6]$/.test(tag)) {
          const text = blockText(child).replace(/\s*\n\s*/g, " ");
          if (text) markdown += `\n${"#".repeat(Number(tag.slice(1)))} ${text}\n\n`;
        } else if (tag === "UL" || tag === "OL") {
          renderList(child);
          markdown += "\n";
        } else if (tag === "TABLE") {
          const rows = [...child.querySelectorAll("tr")];
          rows.forEach((row, index) => {
            const cells = [...row.querySelectorAll("th,td")].map((cell) => blockText(cell).replace(/\s*\n\s*/g, "<br>"));
            markdown += `| ${cells.join(" | ")} |\n`;
            if (index === 0) markdown += `| ${cells.map(() => "---").join(" | ")} |\n`;
          });
          markdown += "\n";
        } else if (tag === "PRE") {
          const text = (child.innerText || "").trim();
          if (text) markdown += `\n\`\`\`\n${text}\n\`\`\`\n\n`;
        } else if (child.querySelector("h1,h2,h3,h4,h5,h6,ul,ol,table,pre")) {
          visit(child);
        } else {
          const text = blockText(child);
          if (!text || (S.summaryPattern.test(text) && text.length < 120)) continue;
          if (/^(复制|重新生成|分享|点赞|点踩|AI生成内容仅供参考)$/.test(oneLine(text))) continue;
          markdown += `${text}\n\n`;
        }
      }
    }
    if (!root.children.length) return blockText(root);
    visit(root);
    return markdown.replace(/\n\s*\n/g, "\n\n").trim();
  }

  function cleanTitle(value) {
    let title = tidy(value).replace(/[\u200B-\u200D\uFEFF]/g, "");
    if (title.includes("\n")) title = title.split("\n")[0];
    return title.replace(/^\d+[.、]\s*/, "");
  }

  function normalizeReferences(rows) {
    const output = [];
    const seen = new Set();
    for (const row of rows) {
      const url = Shared.normalizeSourceUrl(row.url || row.link, location.href);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      let title = cleanTitle(row.title);
      if (!title) {
        try { title = new URL(url).hostname; } catch {}
      }
      output.push({ title, url });
    }
    return output;
  }

  function collectReferenceRows(root = document) {
    const rows = unique(S.references, root).map((anchor) => ({
      title: (anchor.querySelector(".truncate") || anchor).textContent || anchor.innerText || "",
      url: anchor.getAttribute("href") || "",
    }));
    if (!rows.length) {
      const holder = assistantMessages().at(-1);
      const body = answerBody(holder);
      let scope = root === document ? holder : root;
      if (root === document && holder && body === holder) {
        const summary = summaryNodes().filter((node) => holder.contains(node)).at(-1);
        scope = summary || null;
        while (scope && scope !== holder && !scope.querySelector("a[href]")) scope = scope.parentElement;
      }
      if (scope) {
        scope.querySelectorAll("a[href]").forEach((anchor) => {
          const insideAnswer = body && body !== holder && body.contains(anchor);
          if (insideAnswer || anchor.closest(S.user.join(","))) return;
          rows.push({
            title: (anchor.querySelector(".truncate") || anchor).textContent || anchor.innerText || "",
            url: anchor.getAttribute("href") || "",
          });
        });
      }
    }
    return normalizeReferences(rows);
  }

  function summaryNodes() {
    return [...document.querySelectorAll("body *")]
      .filter((node) => {
        const text = (node.innerText || "").trim();
        return text.length < 500 && S.summaryPattern.test(text);
      });
  }

  function scrollReferenceRegion(action = "step") {
    const root = document.scrollingElement || document.documentElement;
    const viewportWidth = Math.max(innerWidth, document.documentElement.clientWidth || 0);
    const viewportHeight = Math.max(innerHeight, document.documentElement.clientHeight || 0);
    const scrollable = (node) => {
      if (!node) return false;
      if (node === root) return node.scrollHeight > viewportHeight + 30;
      const style = getComputedStyle(node);
      return /auto|scroll|overlay/i.test(style.overflowY || "") && node.scrollHeight > node.clientHeight + 30;
    };
    const sidebar = (node) => {
      if (!node || node === root) return false;
      const rect = node.getBoundingClientRect();
      const label = `${String(node.className || "")} ${String(node.id || "")}`.toLowerCase();
      return rect.right < viewportWidth * 0.58 || /sidebar|history|conversation-list|chat-list|left-panel|sider/.test(label) || Boolean(node.closest("aside,nav"));
    };
    const candidates = new Map();
    const add = (node, score) => {
      if (!scrollable(node) || sidebar(node)) return;
      candidates.set(node, Math.max(score, candidates.get(node) ?? -Infinity));
    };
    const references = unique(S.references);
    const messages = assistantMessages();
    const seeds = [...references.slice(-5), ...messages.slice(-3), ...summaryNodes().slice(-3)];
    for (const seed of seeds) {
      let node = seed;
      for (let depth = 0; node && depth < 14; depth += 1, node = node.parentElement) add(node, 400 - depth * 18);
    }
    for (const node of [root, ...document.querySelectorAll("main,section,div")]) {
      if (!scrollable(node) || sidebar(node)) continue;
      const rect = node === root ? { left: 0, right: viewportWidth, width: viewportWidth } : node.getBoundingClientRect();
      const referenceCount = node === root ? references.length : unique(S.references, node).length;
      let score = referenceCount * 35;
      if (rect.right > viewportWidth * 0.8) score += 35;
      if (rect.left > viewportWidth * 0.12) score += 30;
      if (rect.width > viewportWidth * 0.45) score += 20;
      add(node, score);
    }
    const target = [...candidates.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    if (!target) return { found: false, moved: false, atEnd: true, referenceCount: references.length };
    const before = target.scrollTop || 0;
    const height = target.scrollHeight || 0;
    const client = target === root ? viewportHeight : target.clientHeight || viewportHeight;
    let next = before;
    if (action === "start") next = 0;
    else if (action === "end") next = Math.max(0, height - client);
    else next = Math.min(Math.max(0, height - client), before + Math.max(520, client * 0.72));
    target.scrollTop = next;
    target.dispatchEvent(new Event("scroll", { bubbles: true }));
    const after = target.scrollTop || 0;
    return { found: true, moved: Math.abs(after - before) > 1, atEnd: after + client >= height - 8, referenceCount: references.length };
  }

  async function expandReferences(wait, shouldCancel = () => false, log = () => {}, fallbackReferences = []) {
    let references = collectReferenceRows();
    let expected = 0;
    const summaries = summaryNodes();
    for (const node of summaries) {
      const match = (node.innerText || "").match(S.summaryPattern);
      const count = match?.[0]?.match(/参考[了]?\s*(\d+)\s*篇/)?.[1];
      if (count) expected = Math.max(expected, Number(count));
    }
    log("expand_start", `展开前检查：当前 ${references.length} 条，页面声明 ${expected || "未知"} 条`);
    if ((expected && references.length < expected) || (!references.length && summaries.length)) {
      const targets = summaries.filter(visible).sort((a, b) => (a.innerText || "").length - (b.innerText || "").length);
      const target = targets[0];
      if (target) {
        const clickTarget = target.closest('button,[role="button"],[class*="cursor-pointer"]') || target;
        const summaryText = oneLine(target.innerText).slice(0, 100);
        clickTarget.scrollIntoView({ block: "center", inline: "center" });
        log("reference_expand_click", `点击信源展开：${summaryText}`);
        clickTarget.click();
        await wait(1000);
        references = normalizeReferences([...references, ...collectReferenceRows()]);
        log("summary_result", `摘要点击后识别到 ${references.length} 条信源`);
      } else {
        log("summary_missing", "页面有参考摘要文字，但没有找到可见、可点击的摘要节点");
      }
    }
    if (fallbackReferences.length) {
      const before = references.length;
      references = normalizeReferences([...references, ...fallbackReferences]);
      if (references.length > before) log("network_fallback", `DOM 未能完整读取，已从本次响应流补充至 ${references.length} 条信源`);
    }
    let stalled = 0;
    let lastSignature = "";
    for (let round = 0; round < 45; round += 1) {
      if (shouldCancel()) {
        const error = new Error("任务已取消");
        error.code = "CANCELLED";
        throw error;
      }
      references = normalizeReferences([...references, ...collectReferenceRows(), ...fallbackReferences]);
      if (expected && references.length >= expected) break;
      const beforeCount = references.length;
      const more = [...document.querySelectorAll("body *")]
        .filter((node) => visible(node) && /^\s*展开更多\s*$/.test(node.innerText || ""))
        .sort((a, b) => (a.innerText || "").length - (b.innerText || "").length)[0];
      let scroll = { moved: false };
      if (more) {
        more.scrollIntoView({ block: "center" });
        more.click();
        log("reference_more", `已点击“展开更多”，点击前 ${beforeCount} 条`);
        await wait(750);
      } else {
        scroll = scrollReferenceRegion("step");
        await wait(450);
      }
      references = normalizeReferences([...references, ...collectReferenceRows(), ...fallbackReferences]);
      const signature = `${references.length}|${scroll.moved}|${Boolean(more)}`;
      stalled = signature === lastSignature || (references.length === beforeCount && !scroll.moved && !more) ? stalled + 1 : 0;
      lastSignature = signature;
      if (stalled >= 5) break;
    }
    references = normalizeReferences([...references, ...collectReferenceRows(), ...fallbackReferences]);
    const sourceFailed = Boolean(expected && references.length < expected);
    const warnings = sourceFailed ? [`页面声明 ${expected} 篇信源，当前仅提取到 ${references.length} 篇`] : [];
    if (sourceFailed) log("REFERENCES_MISSING", `信源不完整：${references.length}/${expected}；继续保留思考和回答`);
    log("expand_finished", `信源展开结束：${references.length}/${expected || references.length} 条`);
    return { references, expected, warnings, sourceFailed };
  }

  function extractResult(prompt, baselineAnswers = 0) {
    const messages = assistantMessages();
    const holder = messages.at(-1);
    const body = answerBody(holder);
    const warnings = [];
    if (!holder || messages.length <= baselineAnswers) throw new Error("未找到当前提示词对应的豆包回答");
    if (body === holder) warnings.push("未能定位回答正文容器，已使用当前助手消息兜底提取");
    const structured = toMarkdown(body);
    const answer = structured || tidy(body?.innerText || "");
    if (!answer) throw new Error("豆包回答内容为空");
    if (structured) {
      const extracted = structured.replace(/\s/g, "").length;
      const original = (body.innerText || "").replace(/\s/g, "").length;
      if (original > 0 && extracted / original < 0.6) warnings.push(`结构化提取覆盖率约 ${Math.round(extracted / original * 100)}%，请核对回答完整性`);
    } else {
      warnings.push("结构化回答提取结果过短，已使用纯文本兜底");
    }

    let thinking = "";
    let summaryScope = null;
    const allSummaries = summaryNodes();
    const currentSummaries = allSummaries.filter((node) => holder.contains(node));
    const summary = (currentSummaries.length ? currentSummaries : allSummaries).at(-1);
    if (summary) {
      let root = summary;
      let best = summary;
      for (let level = 0; root && level < 7; level += 1, root = root.parentElement) {
        if (root !== holder && !holder.contains(root)) break;
        if (body && root.contains(body)) break;
        const text = tidy(root.innerText || "");
        if (text.length > 25000) break;
        if (S.summaryPattern.test(text)) best = root;
        if (root.querySelector(S.references.join(","))) {
          best = root;
          break;
        }
      }
      thinking = tidy(best.innerText || "");
      summaryScope = best;
    }

    let references = collectReferenceRows(summaryScope || holder || document);
    if (!references.length && summaryScope) {
      references = normalizeReferences([...summaryScope.querySelectorAll("a[href]")].filter((anchor) => (
        !anchor.closest('[class*="md-box-root"],[class*="markdown-body"],.flow-markdown-body')
      )).map((anchor) => ({
        title: (anchor.querySelector(".truncate") || anchor).textContent || "",
        url: anchor.getAttribute("href") || "",
      })));
    }
    return {
      thinking,
      answer,
      sources: references,
      warnings,
      conversationUrl: location.href,
      answerHtml: body?.outerHTML || "",
    };
  }

  function humanChallenge() {
    const challengeVisible = (node) => {
      if (!visible(node)) return false;
      const opacity = Number.parseFloat(getComputedStyle(node).opacity);
      return Number.isNaN(opacity) || opacity >= 0.05;
    };
    const iframes = [...document.querySelectorAll("iframe")].filter((node) => {
      if (!challengeVisible(node) || !/captcha|verify|verification|geetest|turing|hcaptcha|recaptcha|slider/i.test(node.src || "")) return false;
      const box = node.getBoundingClientRect();
      return box.width >= 100 && box.height >= 60;
    });
    const overlaySelectors = [
      '[class*="captcha"]', '[id*="captcha"]', '[class*="verify"]', '[id*="verify"]',
      '[class*="verification"]', '[class*="geetest"]', '[class*="turing"]',
      '[class*="risk"]', '[class*="slider"]', '[class*="drag"]', '[role="dialog"]',
    ];
    const overlays = unique(overlaySelectors).filter(challengeVisible);
    const textOverlays = [...document.querySelectorAll('div,section,[role="dialog"]')].filter((node) => {
      if (!challengeVisible(node)) return false;
      const text = (node.innerText || "").trim();
      if (!text || text.length > 600 || !S.challengeText.test(text)) return false;
      const style = getComputedStyle(node);
      return style.position === "fixed" || style.position === "absolute" || Boolean(node.closest('[role="dialog"]'));
    });
    const dragMatch = overlays.some((node) => /拖动|拖拽|滑动|滑块|请选择所有符合/.test(node.innerText || ""));
    const inFloatingLayer = (node) => {
      let current = node.parentElement;
      while (current && current !== document.body) {
        const position = getComputedStyle(current).position;
        if (position === "fixed" || position === "absolute") return true;
        current = current.parentElement;
      }
      return false;
    };
    const sizeGroups = new Map();
    for (const image of document.querySelectorAll("img")) {
      if (!challengeVisible(image) || !inFloatingLayer(image)) continue;
      const box = image.getBoundingClientRect();
      if (box.width < 56 || box.height < 56) continue;
      const key = `${Math.round(box.width)}x${Math.round(box.height)}`;
      sizeGroups.set(key, (sizeGroups.get(key) || 0) + 1);
    }
    const imageGridMatch = [...sizeGroups.values()].some((count) => count === 9);
    const fullscreenOverlayMatch = overlays.some((node) => {
      const style = getComputedStyle(node);
      const box = node.getBoundingClientRect();
      const background = style.backgroundColor || "";
      const dimmed = background && background !== "transparent" && !/^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/.test(background);
      const hasIframe = [...node.querySelectorAll("iframe")].some(challengeVisible);
      return (style.position === "fixed" || style.position === "absolute")
        && box.width >= innerWidth * 0.8 && box.height >= innerHeight * 0.8 && (dimmed || hasIframe);
    });
    return iframes.length > 0 || textOverlays.length > 0 || dragMatch || imageGridMatch || fullscreenOverlayMatch;
  }

  function loginRequired() {
    const entry = [...document.querySelectorAll('button,a,[role="button"]')].some((node) => (
      visible(node) && /^(登录|注册|登录\/注册)$/.test(oneLine(node.innerText || node.getAttribute("aria-label")))
    ));
    return entry && !composer();
  }

  const api = {
    tidy, oneLine, unique, visible, composer, composerValue, userMessages, promptSeen,
    assistantMessages, answerBody, generationState, answerSnapshot, toMarkdown,
    normalizeReferences, collectReferenceRows, summaryNodes, scrollReferenceRegion,
    expandReferences, extractResult, humanChallenge, loginRequired,
  };
  globalThis.DoubaoExtractor = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
