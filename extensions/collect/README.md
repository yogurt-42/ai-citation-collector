# 豆包批量采集

只做采集：后台小窗串行提问豆包，抓思考过程、信源标题与链接、最终回答，导出 ZIP。

**单独装它也能用**：装好后有自己的工作台，可以手工建任务、看结果、导 ZIP。

它同时是对外的**数据提供方**——`background.js` 里注册了三个协议方法，供 `extensions/match` 调用：

| 方法 | 作用 |
|---|---|
| `DOUBAO_COLLECTOR_PING` | 握手，返回 `{ name, version, protocolVersion }`，目前 `protocolVersion = 1` |
| `DOUBAO_COLLECTOR_LIST_BATCHES` | 列出批次摘要 |
| `DOUBAO_COLLECTOR_GET_BATCH_PAGE` | 分页读批次任务（`offset` / `limit`，带 `expectedUpdatedAt` 一致性校验） |

改协议要同时看 `extensions/match/collector-client.js`（那边的 `PROTOCOL_VERSION` 必须跟着动）。

用法：[根目录 README](../../README.md)。
