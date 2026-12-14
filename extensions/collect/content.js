(() => {
  const E = globalThis.DoubaoExtractor;
  const S = globalThis.DoubaoSelectors;
  const CHANNEL = "doubao-batch-capture-v1";
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let activeJob = null;
  let cancelled = false;
  let latestCapture = { matched: false, pending: 0, done: false, eventCount: 0, error: "" };
  const captureRequests = new Map();

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.channel !== CHANNEL || event.data?.type !== "capture") return;
    latestCapture = event.data.state || latestCapture;
    const pending = captureRequests.get(event.data.requestId);
    if (pending) {
      clearTimeout(pending.timer);
      captureRequests.delete(event.data.requestId);
      pending.resolve(latestCapture);
    }
  });

  function captureSnapshot() {
    const requestId = `${Date.now()}-${Math.random()}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        captureRequests.delete(requestId);
        resolve(latestCapture);
      }, 1500);
      captureRequests.set(requestId, { resolve, timer });
      window.postMessage({ channel: CHANNEL, type: "command", action: "snapshot", requestId }, "*");
    });
  }

  async function resetCapture() {
    const requestId = `${Date.now()}-${Math.random()}`;
    const promise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        captureRequests.delete(requestId);
        resolve(latestCapture);
      }, 1500);
      captureRequests.set(requestId, { resolve, timer });
    });
    latestCapture = { matched: false, pending: 0, done: false, eventCount: 0, error: "" };
    window.postMessage({ channel: CHANNEL, type: "command", action: "reset", requestId }, "*");
    return promise;
  }

  function taskError(message, code = "COLLECT_FAILED") {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function checkCancelled() {
    if (cancelled) throw taskError("任务已取消", "CANCELLED");
    if (E.humanChallenge()) throw taskError("豆包页面需要完成验证码或安全验证，处理后点击继续", "HUMAN_REQUIRED");
  }

  function progress(taskId, phase, message, level = "info") {
    chrome.runtime.sendMessage({ type: "TASK_PROGRESS", taskId, phase, message, level }).catch(() => {});
  }

  async function ensureFreshConversation() {
    let input = E.composer();
    if (input && E.userMessages().length === 0 && !E.composerValue(input).trim()) {
      return { baselineAnswers: E.assistantMessages().length };
    }
    const target = [...document.querySelectorAll('button,a,[role="button"],span,div')]
      .filter((node) => E.visible(node) && E.oneLine(node.innerText || node.textContent) === "新对话")
      .sort((a, b) => (a.innerText || "").length - (b.innerText || "").length)[0];
    const button = target?.closest('button,a,[role="button"],[class*="sidebar_nav_item"],[class*="nav-link"]') || target;
    button?.click();
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      checkCancelled();
      await wait(250);
      input = E.composer();
      if (input && E.userMessages().length === 0 && !E.composerValue(input).trim()) {
        return { baselineAnswers: E.assistantMessages().length };
      }
    }
    throw taskError("未能切换到空白对话，为避免串入上一题，本轮尚未发送", "FRESH_CHAT_FAILED");
  }

  async function fillComposer(prompt) {
    const input = E.composer();
    if (!input) throw taskError("未找到豆包输入框", "COMPOSER_MISSING");
    input.focus();
    input.scrollTop = input.scrollHeight;
    const editable = input.isContentEditable || input.contentEditable === "true";
    if (editable) {
      input.innerHTML = "";
      input.innerText = prompt;
      const range = document.createRange();
      range.selectNodeContents(input);
      range.collapse(false);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    } else {
      const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) {
        setter.call(input, "");
        setter.call(input, prompt);
      } else {
        input.value = prompt;
      }
      input.selectionStart = input.selectionEnd = prompt.length;
    }
    input.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: prompt }));
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: prompt }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(50);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: prompt }));
    if (E.tidy(E.composerValue(input)) !== E.tidy(prompt)) {
      throw taskError("提示词没有成功写入豆包输入框", "INPUT_FAILED");
    }
  }

  async function submitPrompt() {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      checkCancelled();
      const button = E.unique(S.send).find((node) => E.visible(node) && !node.disabled && node.getAttribute("aria-disabled") !== "true");
      if (button) {
        button.scrollIntoView({ block: "center", inline: "center" });
        button.click();
        return;
      }
      await wait(150);
    }
    const input = E.composer();
    if (!input) throw taskError("豆包发送按钮未就绪", "SEND_FAILED");
    for (const type of ["keydown", "keypress", "keyup"]) {
      input.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
    }
  }

  async function confirmPromptSent(prompt) {
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      checkCancelled();
      const capture = await captureSnapshot();
      const state = E.generationState();
      if (!E.composerValue().trim() && (E.promptSeen(prompt) || capture.matched || state.loading)) return capture;
      await wait(250);
    }
    throw taskError("豆包没有确认收到本轮提问，请检查页面后重试", "SEND_NOT_CONFIRMED");
  }

  async function waitForAnswer(prompt, baselineAnswers, timeoutMs) {
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    let lastAnswer = "";
    let stable = 0;
    let sawLoading = false;
    let finishedAt = 0;
    while (Date.now() < deadline) {
      checkCancelled();
      await wait(750);
      const capture = await captureSnapshot();
      if (capture.error) throw taskError(`豆包响应流读取异常：${capture.error}`, "STREAM_FAILED");
      const state = E.answerSnapshot(prompt, baselineAnswers, capture);
      sawLoading = sawLoading || state.loading;
      if (!state.answer || !state.currentTurn) continue;
      stable = state.answer === lastAnswer ? stable + 1 : 0;
      lastAnswer = state.answer;
      if (capture.done || state.actionReady || (sawLoading && !state.loading)) finishedAt = finishedAt || Date.now();
      const elapsed = Date.now() - startedAt;
      const finished = !state.loading && elapsed >= 6000 && (
        (finishedAt && state.referenceReady && stable >= 2)
        || (state.actionReady && stable >= 2)
        || (finishedAt && Date.now() - finishedAt >= 15000 && stable >= 2)
      );
      if (finished) return { timeout: false };
    }
    if (lastAnswer) return { timeout: true };
    throw taskError(`等待豆包回答超过 ${Math.round(timeoutMs / 1000)} 秒`, "ANSWER_TIMEOUT");
  }

  async function collect(task) {
    cancelled = false;
    const timeoutMs = Math.max(30, Number(task.timeoutSeconds) || 300) * 1000;
    let baselineAnswers = 0;
    if (task.resume) {
      progress(task.id, "recovering", "恢复当前回答");
      const capture = await captureSnapshot();
      if (!E.promptSeen(task.prompt) && !capture.matched && !E.assistantMessages().length) {
        throw taskError("页面已变化，无法安全恢复；请重试该任务", "RECOVERY_FAILED");
      }
    } else {
      progress(task.id, "preparing", "准备页面并检查输入框");
      const inputDeadline = Date.now() + 30000;
      while (!E.composer() && Date.now() < inputDeadline) {
        checkCancelled();
        if (E.loginRequired()) throw taskError("豆包尚未登录，请打开采集页登录后点击继续", "AUTH_REQUIRED");
        await wait(500);
      }
      if (!E.composer()) {
        if (E.loginRequired()) throw taskError("豆包尚未登录，请打开采集页登录后点击继续", "AUTH_REQUIRED");
        throw taskError("豆包输入框未就绪，请检查登录状态或页面是否改版", "COMPOSER_MISSING");
      }
      progress(task.id, "composer_ready", "豆包输入框已就绪");
      ({ baselineAnswers } = await ensureFreshConversation());
      progress(task.id, "fresh_chat", "空白对话已确认，不会混入上一题");
      await resetCapture();
      progress(task.id, "capture_ready", "回答响应监听已重置");
      await fillComposer(task.prompt);
      progress(task.id, "input_filled", "提示词已写入输入框");
      await wait(350);
      await submitPrompt();
      progress(task.id, "submitting", "已执行发送，等待平台确认");
      const acknowledgement = await chrome.runtime.sendMessage({
        type: "TASK_PROGRESS", taskId: task.id, phase: "sent", promptSent: true,
        message: "提问已提交，发送状态已持久化",
      });
      if (!acknowledgement?.ok) throw taskError(acknowledgement?.error || "发送状态保存失败", "STATE_SAVE_FAILED");
      await confirmPromptSent(task.prompt);
      progress(task.id, "confirmed", "豆包已确认收到本轮提问");
    }
    progress(task.id, "waiting", "等待回答完成");
    const waitResult = await waitForAnswer(task.prompt, baselineAnswers, timeoutMs);
    progress(task.id, "answer_ready", waitResult.timeout ? "等待结束超时，将保存当前回答并标记警告" : "回答生成结束", waitResult.timeout ? "warning" : "info");
    progress(task.id, "expanding", "展开思考过程与信源");
    const capture = await captureSnapshot();
    const expanded = await E.expandReferences(wait, () => { checkCancelled(); return cancelled; }, (phase, message) => progress(task.id, phase, message), capture.sources || []);
    progress(task.id, "references_ready", `信源展开完成，当前识别 ${expanded.references.length} 条`);
    progress(task.id, "extracting", "提取思考过程、信源和最终回答");
    const result = E.extractResult(task.prompt, baselineAnswers);
    result.sources = E.normalizeReferences([...expanded.references, ...result.sources]);
    result.warnings.push(...expanded.warnings);
    result.sourceFailed = expanded.sourceFailed;
    result.expectedSourceCount = expanded.expected;
    if (waitResult.timeout) result.warnings.push("等待生成结束超时，已保存当前回答，请核对完整性");
    progress(task.id, "extracted", `内容提取完成：回答 ${result.answer.length} 字，信源 ${result.sources.length} 条`);
    return result;
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "PING") {
      sendResponse({ ok: true, activeTaskId: activeJob?.task.id || "", pageUrl: location.href });
      return false;
    }
    if (message?.type === "CHECK_HUMAN") {
      sendResponse({ ok: true, clear: !E.humanChallenge() });
      return false;
    }
    if (message?.type === "CHECK_PAGE") {
      sendResponse({
        ok: true,
        human: Boolean(E.humanChallenge()),
        login: Boolean(E.loginRequired()),
        composer: Boolean(E.composer()),
        busy: Boolean(activeJob),
      });
      return false;
    }
    if (message?.type === "CANCEL_TASK") {
      if (!message.taskId || activeJob?.task.id === message.taskId) cancelled = true;
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type !== "COLLECT_TASK") return false;
    if (activeJob && activeJob.task.id !== message.task.id) {
      sendResponse({ ok: false, error: { code: "PAGE_BUSY", message: "采集页仍在执行另一项任务" } });
      return false;
    }
    if (!activeJob) {
      const job = { task: message.task, promise: null };
      job.promise = collect(message.task).finally(() => {
        if (activeJob === job) activeJob = null;
      });
      activeJob = job;
      job.promise.then((result) => {
        chrome.runtime.sendMessage({
          type: "TASK_RESULT", batchId: job.task.batchId, taskId: job.task.id, result,
        }).catch(() => {});
      }, (error) => {
        chrome.runtime.sendMessage({
          type: "TASK_ERROR",
          batchId: job.task.batchId,
          taskId: job.task.id,
          error: { code: error.code || "COLLECT_FAILED", message: error.message || String(error) },
        }).catch(() => {});
      });
    }
    sendResponse({ ok: true, accepted: true });
    return false;
  });

  chrome.runtime.sendMessage({ type: "CONTENT_READY", url: location.href }).catch(() => {});
})();
