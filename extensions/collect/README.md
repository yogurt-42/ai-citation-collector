# 采集（主体）

这是整个项目的主体：批量把关键词丢给 AI，串行提问，采集每题的**思考过程、回答正文、信源标题与链接**，导出 ZIP。

单独装它就能完整使用——匹配（`extensions/match`）只是在这堆数据上做的可选项，不装不影响采集。

## 对外协议

它同时是数据提供方。`background.js` 注册了三个方法供匹配插件调用：

| 方法 | 作用 |
|---|---|
| `DOUBAO_COLLECTOR_PING` | 握手，返回 `{ name, version, protocolVersion }`，目前 `protocolVersion = 1` |
| `DOUBAO_COLLECTOR_LIST_BATCHES` | 列出批次摘要 |
| `DOUBAO_COLLECTOR_GET_BATCH_PAGE` | 分页读批次任务（`offset` / `limit`，带 `expectedUpdatedAt` 一致性校验） |

改协议要同时改 `extensions/match/collector-client.js` 里的 `PROTOCOL_VERSION`。

## 平台

当前只支持豆包。平台相关的改动面见根目录 README 的[新增平台](../../README.md#新增平台)。

用法：[根目录 README](../../README.md)。
