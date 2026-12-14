# 豆包引用检测套件

[![License](https://img.shields.io/badge/License-MIT-green)](LICENSE)
[![Chrome](https://img.shields.io/badge/Chrome%20%2F%20Edge-%E2%89%A5%20116-blue)](https://www.google.com/chrome/)
[![Manifest](https://img.shields.io/badge/Manifest-V3-lightgrey)](https://developer.chrome.com/docs/extensions/develop/migrate)

> 拿一份文章表格，让豆包把上面的关键词跑一遍，自动整理出**哪些文章被引用了、被哪些关键词引用、证据在哪一次对话里**。
>
> 浏览器扩展，全程本地运行，不经过任何第三方服务器。

**非官方工具**，与豆包 / 字节跳动无关。它是"自动化你自己账号里的操作"，不是接口调用，所以豆包改版就可能失效——见 [失效了怎么办](#失效了怎么办)。

---

## 装哪个？

一共三个包，按需选一个（或两个）：

| 包 | 目录 | 用在哪 |
|---|---|---|
| **豆包采集匹配**（傻瓜版） | `extensions/suite` | 想一次跑完整个流程：**装这个就够了** |
| 豆包引用匹配 | `extensions/match` | 只做匹配，采集交给别的工具 / 已有采集数据 |
| 豆包批量采集 | `extensions/collect` | 只要豆包的回答和信源，不需要文章引用检测 |

后两个是模块版，**必须两个一起装**：`match` 用 `chrome.management` 按名字发现 `collect`，握手要求 `protocolVersion = 1`，然后分页读取批次结果。傻瓜版是把这两套合并进一个扩展，顺带加了项目制调度、首次引导和图文教程。

> 模块版申请了 `management` 权限（发现同机另一个扩展要用它），本地加载没问题，上 Chrome 应用商店会被重点审查。傻瓜版没有这个权限。

---

## 安装

1. 到 [Releases](../../releases) 下载对应的 zip，解压；或者直接 `git clone` 这个仓库
2. 地址栏打开 `chrome://extensions`（Edge 是 `edge://extensions`），打开右上角**开发者模式**
3. **加载已解压的扩展程序** → 选中解压出来的目录
   - 傻瓜版：选 `doubao-citation-suite-extension`（即本仓库的 `extensions/suite`）
   - 模块版：`match` 和 `collect` 各加一次
4. 打开 <https://www.doubao.com> 登录一次，扩展就能在后台小窗里跑

Chrome / Edge ≥ 116（用到了 `offscreen` 与 service worker 的一些特性）。

---

## 工作流

```
上传文章表格  →  每行加一个关键词  →  自动串行提问 + 采集  →  自动匹配引用  →  看证据 / 导出 Excel
```

### 1. 上传文章表格

一份 xlsx / csv，第一行必须正好有这五列表头：

| 文章ID | 文章标题 | 发布状态 | 发布时间 | 发布链接 |
|---|---|---|---|---|
| A001 | 示例文章 | 发布成功 | 2026-01-01 10:00 | https://example.com/article/1 |

只有 **发布状态 = 发布成功** 且 **发布链接非空** 的行会进入检测，其余行自动跳过（跳过多少行会写进项目信息里）。`csv` 支持 UTF-8 和 GB18030 两种编码。

### 2. 添加关键词

每行一个关键词，一次可以粘贴一整列，每一行会作为一道独立问题发给豆包。可以分多次添加，新的一批自动排队，结果**累计**到同一批文章上。支持自定义提问模板，`{keyword}` 会被替换成关键词。

### 3. 采集

后台开一个小窗串行提问，抓取：思考过程、信源标题与链接、最终回答。需要登录或者遇到人机验证时**自动暂停**，扩展图标角标变成 `!`，处理好之后点「我已完成」继续（设置里可以开"验证完成后自动继续"）。

### 4. 匹配

把采集到的信源链接和文章发布链接**规范化后精确比对**：

- 去掉埋点参数（`share_token`、`spm`、`tt_from` 等几十个）、解豆包/头条系的跳转包裹、解 HTML 实体
- 抖音 `v.douyin.com` 短链在本地解析成真实链接（10s 超时、失败退避 5 分钟、结果有缓存）
- 保留命中时间顺序，给出"首次命中"和每条证据对应的豆包对话链接

### 5. 导出

Excel 两个 sheet：`文章引用检测`（每篇是否被引用、次数）、`引用关键词明细`（哪篇被哪个关键词命中几次）。

---

## 截图

| 创建项目 | 添加关键词 |
|---|---|
| ![创建项目](docs/screenshots/create-project.png) | ![添加关键词](docs/screenshots/add-keywords.png) |

| 采集与匹配 | 引用结果 |
|---|---|
| ![采集](docs/screenshots/collecting.png) | ![结果](docs/screenshots/results.png) |

更多截图见 `extensions/suite/tutorial/assets/`，扩展里也内置了图文教程（工作台右上角）。

---

## 数据存在哪

全部在 `chrome.storage.local`（申请了 `unlimitedStorage`），不上传、不同步、无账号体系。

- **卸载扩展 = 数据没了**，先导出再卸载
- 备份 = 导出 Excel + 备份浏览器配置目录
- 项目可以单独删除，删了不可恢复

---

## 失效了怎么办

这套东西的地基是豆包页面的 DOM，只有一处：**`selectors.js`**。

它按优先级列了多组候选选择器（输入框、发送按钮、用户/助手消息、回答正文、信源链接），还带一组验证页特征词。豆包改版后如果出现"找不到输入框""抓不到信源"，按这个顺序改：

1. 改 `selectors.js`，把新的选择器**加到候选数组最前面**（别删旧的，容错靠它）
2. 三个目录里 `collect/selectors.js` 和 `suite/selectors.js` 必须**同步改**（CI 会检查，见下）

其次看 `extractor.js`（从 DOM 里抽结构化数据）和 `page-hook.js`（MAIN world 里挂的钩子）。

---

## 隐私与边界

- **不上报任何数据**。全仓库唯一的外网请求是 `url-normalizer.js` 解析抖音短链，`fetch` 目标受 `host_permissions` 限制
- **没有远程代码**，没有 `eval`，没打包任何统计 SDK
- 只操作**你自己登录的账号**：不做多账号并发、不绕过验证、不做请求伪造
- 自动化操作违反平台条款的风险由使用者自负；建议低频、人工在场

---

## 开发

```
extensions/
  match/    匹配插件（依赖 collect）
  collect/  采集插件（对外提供 protocolVersion=1 的读取协议）
  suite/    二合一（= match + collect + 项目层）
docs/screenshots/   文档用图
scripts/check-sync.mjs   重复文件一致性检查
.github/workflows/ci.yml
```

**没有构建步骤**，每个目录就是可直接"加载已解压"的扩展，改完刷新扩展即可。

### 重复文件规则

三个包之间有一批文件是**逐字节相同**的副本（历史原因，手动拼装）。改的时候要一起改：

| 文件 | 在哪些目录 |
|---|---|
| `matcher.js` `url-normalizer.js` `article-import.js` `exporter.js` | `match/` `suite/` |
| `shared.js` `selectors.js` `extractor.js` `content.js` `page-hook.js` `offscreen.html` `offscreen.js` | `collect/` `suite/` |

CI 会逐字节比对这张表，**不同步就报红**。本地先自查：

```bash
node scripts/check-sync.mjs
```

### CI 检查什么

- 所有 `.js` 通过 `node --check`（vendor 除外）
- 三个 `manifest.json` 能解析、`manifest_version = 3`、有 `name`/`version`
- 上面那张表的文件跨目录内容一致

---

## 许可

代码 MIT，见 [LICENSE](LICENSE)。

`vendor/xlsx.full.min.js` 是 [SheetJS](https://sheetjs.com/) 社区版，Apache-2.0，许可证原文在 `vendor/LICENSE`。

## 相关

前一代桌面端工具 [doubao-keyword-collector](https://github.com/yogurt-42/doubao-keyword-collector) 已停止维护，功能轻量化迁到了这里。
