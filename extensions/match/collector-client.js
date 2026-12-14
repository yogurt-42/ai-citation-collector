(() => {
  "use strict";

  const COLLECTOR_NAME = "豆包批量采集";
  const PROTOCOL_VERSION = 1;
  const PAGE_SIZE = 100;

  function errorMessage(error) {
    if (typeof error === "string") return error;
    return error?.message || String(error || "未知错误");
  }

  async function send(extensionId, message) {
    let response;
    try {
      response = await chrome.runtime.sendMessage(extensionId, message);
    } catch (error) {
      throw new Error(`无法读取采集扩展：${errorMessage(error)}`);
    }
    if (!response?.ok) throw new Error(errorMessage(response?.error || "采集扩展拒绝了请求"));
    return response.result;
  }

  async function ping(extensionId) {
    const result = await send(extensionId, { type: "DOUBAO_COLLECTOR_PING" });
    if (result?.name !== COLLECTOR_NAME || result?.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error("采集扩展协议版本不兼容，需要 protocolVersion=1");
    }
    return result;
  }

  async function discover() {
    let extensions;
    try {
      extensions = await chrome.management.getAll();
    } catch (error) {
      throw new Error(`无法检查已安装扩展：${errorMessage(error)}`);
    }
    const candidates = extensions.filter((item) => (
      item.enabled && item.name === COLLECTOR_NAME && item.id !== chrome.runtime.id
    ));
    if (!candidates.length) throw new Error("未发现已启用的“豆包批量采集”扩展");
    let lastError = null;
    for (const candidate of candidates) {
      try {
        const handshake = await ping(candidate.id);
        return {
          id: candidate.id,
          name: handshake.name,
          version: handshake.version || candidate.version || "",
          protocolVersion: handshake.protocolVersion,
        };
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(`采集扩展握手失败：${errorMessage(lastError)}`);
  }

  async function listBatches() {
    const collector = await discover();
    const batches = await send(collector.id, { type: "DOUBAO_COLLECTOR_LIST_BATCHES" });
    if (!Array.isArray(batches)) throw new Error("采集扩展返回了无效的批次列表");
    return batches;
  }

  async function getBatch(batchId, expectedUpdatedAt) {
    if (!batchId) throw new Error("缺少采集批次 ID");
    const collector = await discover();
    const tasks = [];
    let offset = 0;
    let expected = expectedUpdatedAt ?? null;
    let batch = null;
    let expectedTotal = null;
    const visitedOffsets = new Set();

    while (true) {
      if (visitedOffsets.has(offset)) throw new Error("采集扩展分页未向前推进，已停止读取");
      visitedOffsets.add(offset);
      const message = {
        type: "DOUBAO_COLLECTOR_GET_BATCH_PAGE",
        batchId,
        offset,
        limit: PAGE_SIZE,
      };
      if (expected != null) message.expectedUpdatedAt = expected;
      const page = await send(collector.id, message);
      if (!page || !Array.isArray(page.tasks) || !page.batch) {
        throw new Error("采集扩展返回了无效的批次分页");
      }
      if (expected == null) expected = page.updatedAt;
      if (page.updatedAt !== expected || page.batch.updatedAt !== expected) {
        throw new Error("采集批次在读取期间发生变化，请重新匹配");
      }
      if (page.offset !== offset || !Number.isInteger(page.nextOffset) || page.nextOffset <= offset && page.tasks.length) {
        throw new Error("采集扩展返回了无效的分页位置");
      }
      if (expectedTotal == null) expectedTotal = page.total;
      if (page.total !== expectedTotal || !Number.isInteger(page.total) || page.total < 0) {
        throw new Error("采集批次任务总数在读取期间发生变化，请重新匹配");
      }
      if (!batch) batch = { ...page.batch };
      if (page.batch.id !== batchId) throw new Error("采集扩展返回了其他批次的数据");
      tasks.push(...page.tasks);
      if (page.nextOffset >= page.total) {
        if (tasks.length !== page.total) throw new Error("采集批次分页数量不完整，请重新匹配");
        return { batch, tasks, updatedAt: expected };
      }
      if (page.nextOffset <= offset) throw new Error("采集扩展分页未向前推进，已停止读取");
      offset = page.nextOffset;
    }
  }

  globalThis.CollectorClient = Object.freeze({
    COLLECTOR_NAME,
    PROTOCOL_VERSION,
    discover,
    listBatches,
    getBatch,
  });
})();
