(() => {
  if (window.__doubaoBatchCaptureInstalled) return;
  window.__doubaoBatchCaptureInstalled = true;
  const CHANNEL = "doubao-batch-capture-v1";
  let capture = freshCapture();

  function freshCapture() {
    return {
      matched: false,
      pending: 0,
      done: false,
      eventCount: 0,
      sources: [],
      error: "",
      startedAt: Date.now(),
      finishedAt: 0,
    };
  }

  function publicState() {
    return { ...capture };
  }

  function publish(requestId = "") {
    window.postMessage({ channel: CHANNEL, type: "capture", requestId, state: publicState() }, "*");
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.channel !== CHANNEL || event.data?.type !== "command") return;
    if (event.data.action === "reset") capture = freshCapture();
    if (event.data.action === "reset" || event.data.action === "snapshot") publish(event.data.requestId);
  });

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const input = args[0];
    const url = typeof input === "string" ? input : input?.url || "";
    const response = await originalFetch(...args);
    if (!url.includes("/chat/completion")) return response;

    capture.matched = true;
    capture.done = false;
    capture.startedAt = capture.startedAt || Date.now();
    capture.pending += 1;
    publish();
    if (!response.body) {
      capture.pending -= 1;
      capture.done = capture.pending <= 0;
      capture.finishedAt = Date.now();
      publish();
      return response;
    }

    const cloned = response.clone();
    (async () => {
      try {
        const reader = cloned.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const result = await reader.read();
          if (result.done) break;
          buffer += decoder.decode(result.value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            const value = line.trim();
            if (!value.startsWith("data:")) continue;
            capture.eventCount += 1;
            const raw = value.slice(5).trim();
            if (!raw || raw === "[DONE]") continue;
            try {
              const payload = JSON.parse(raw);
              const found = globalThis.DoubaoShared.extractEventSources([payload]);
              if (found.length) {
                capture.sources = [...new Map([...capture.sources, ...found].map((item) => [item.url, item])).values()];
                publish();
              }
            } catch {}
          }
          if (capture.eventCount % 25 === 0) publish();
        }
      } catch (error) {
        capture.error = String(error?.message || error);
      } finally {
        capture.pending = Math.max(0, capture.pending - 1);
        capture.done = capture.pending <= 0;
        capture.finishedAt = Date.now();
        publish();
      }
    })();
    return response;
  };
})();
