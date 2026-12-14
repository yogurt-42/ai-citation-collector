# AI 引用采集器

[![License](https://img.shields.io/badge/License-MIT-green)](LICENSE)
[![Chrome](https://img.shields.io/badge/Chrome%20%2F%20Edge-%E2%89%A5%20116-blue)](https://www.google.com/chrome/)
[![Manifest](https://img.shields.io/badge/Manifest-V3-lightgrey)](https://developer.chrome.com/docs/extensions/develop/migrate)

> 把一批关键词丢给 AI，让它一个个答，**把每一次的回答和它引用到的信源采下来**，存成本地结构化数据，能导 ZIP、能导 Excel。
>
> 需要的话再加一块可选的匹配：把你的文章和你采集到的信源对上号，看哪几篇被引用了。
>
> 浏览器扩展，全程本地运行，不经过任何第三方服务器。

**采集是主体，匹配是可选扩展。** 只装采集也能完整跑：建任务 → 拿回答和信源 → 导出。匹配是另一件事，装不装都不影响采集。

当前支持 **豆包**（`www.doubao.com`）。平台相关代码集中在少数几个文件里，加别的 AI 平台见 [新增平台](#新增平台)。

**非官方工具**，与任何 AI 平台方无关。它自动化的是"你自己账号里的操作"，不是接口调用，所以平台前端改版就可能失效——见 [失效了怎么办](#失效了怎么办)。

---

## 装哪个？

| 包 | 目录 | 需要它做什么 |
|---|---|---|
| **AI 批量采集** | `extensions/collect` | **主体**。串行提问、采集回答与信源、导出 ZIP |
| 引用匹配 | `extensions/match` | **可选扩展**。拿文章表去比对你采集到的信源 |
| 采集 + 匹配（便利包） | `extensions/suite` | 上面两件事装在一个扩展里，带项目制、首次引导和图文教程 |

- **只想采集** → 只装 `collect`
- **要判断文章被引用了没** → `collect` + `match`（两个都装，`match` 靠 `collect` 供数据）
- **不想管两个扩展** → 只装 `suite`，它就是前面两个的合并版

`match` 用 `chrome.management` 按名字发现 `collect`，握手要求 `protocolVersion = 1`，然后分页读取批次结果。便利包是两套代码合并，所以不需要 `management` 权限，权限面反而更小。

---

## 安装

1. 到 [Releases](../../releases) 下载对应的 zip 解压；或者 `git clone` 本仓库
2. 打开 `chrome://extensions`（Edge 是 `edge://extensions`），启用右上角**开发者模式**
3. **加载已解压的扩展程序** → 选中解压出来的目录（里面直接能看到 `manifest.json` 的那一层）
   - 采集：选 `ai-citation-collect-extension`
   - 匹配：再把 `ai-citation-match-extension` 加一次
   - 便利包：只选 `ai-citation-suite-extension`
4. 打开对应平台的网页，登录一次

Chrome / Edge ≥ 116（用到了 `offscreen` 与 service worker 的一些特性）。

---

## 只用采集

```
新建任务（名称 + 一批关键词）→ 后台小窗一题一题跑 → 每题的思考过程 / 回答 / 信源 → 导出 ZIP
```

- 关键词**每行一个**，一次可粘贴整列，支持从表格直接粘（表头会被自动跳过），重复项会提示但不阻止
- 可自定义提问模板，`{keyword}` 会被替换成关键词——你想问"帮我查一下 {keyword}"之类的，改这里，不用改代码
- 后台开一个小窗串行提问；到点没回应、页面没加载出来会重试，失败的任务可以单条重跑
- **需要登录或遇到人机验证时自动暂停**，扩展图标角标变 `!`，处理完点「我已完成」接着跑（设置里可开"验证完成后自动继续"）
- 桌面通知 + 提示音（提示音走 offscreen 文档，不受 service worker 休眠影响）
- 导出 ZIP：每题一个目录，含回答正文、思考过程、信源清单

采集结果是**本地数据源**：同一个批次可以被匹配插件反复读取，不用重跑采集。

---

## 加装匹配（可选）

```
上传文章表格 → 每行一个关键词 → 采集 → 自动把信源和文章对上 → 看证据 / 导出 Excel
```

### 文章表格

xlsx / csv，第一行必须正好这五列：

| 文章ID | 文章标题 | 发布状态 | 发布时间 | 发布链接 |
|---|---|---|---|---|
| A001 | 示例文章 | 发布成功 | 2026-01-01 10:00 | https://example.com/article/1 |

只有 **发布状态 = 发布成功** 且 **发布链接非空** 的行进入检测，其余自动跳过（跳过多少行会写进项目信息）。`csv` 支持 UTF-8 和 GB18030。

### 匹配口径

把采集到的信源链接和文章发布链接**规范化后精确比对**，不打模糊分：

- 去埋点参数（`share_token`、`spm`、`tt_from` 等几十个）、解跳转包裹、解 HTML 实体、去锚点
- 抖音 `v.douyin.com` 短链在本地解析成真实链接，10s 超时、失败退避 5 分钟、结果带缓存
- 保留命中时间顺序，给出「首次命中」和每条证据对应的原对话链接

匹配可以随时重跑，改完文章表重算一遍就行，采集数据不用动。

### 导出

Excel 两个 sheet：`文章引用检测`（每篇是否被引用、被引用次数）、`引用关键词明细`（哪篇被哪个关键词命中几次）。

---

## 截图

| 新建采集 | 添加关键词 |
|---|---|
| ![创建项目](docs/screenshots/create-project.png) | ![添加关键词](docs/screenshots/add-keywords.png) |

| 采集进行中 | 引用结果（加装匹配后） |
|---|---|
| ![采集](docs/screenshots/collecting.png) | ![结果](docs/screenshots/results.png) |

更多图在 `extensions/suite/tutorial/assets/`，便利包里也内置了图文教程（工作台右上角）。

---

## 数据存在哪

全部在 `chrome.storage.local`（申请了 `unlimitedStorage`），不上传、不同步、无账号体系。

- **卸载扩展 = 数据没了**，先导出再卸载
- 备份 = 导出 ZIP / Excel + 备份浏览器配置目录
- 项目可单独删除，删了不可恢复

---

## 失效了怎么办

地基是平台页面的 DOM。平台相关的东西只有这么几处，改版后按这个顺序看：

| 症状 | 先改哪 |
|---|---|
| 找不到输入框 / 点了发送没反应 | `selectors.js`（把新选择器加到候选数组**最前面**，别删旧的） |
| 抓不到回答、信源为空 | `extractor.js` + `selectors.js` |
| 消息截不到、抓的是旧的 | `page-hook.js`（MAIN world 的钩子） |
| 页面根本没注入 | `manifest.json` 的 `content_scripts.matches` |

`selectors.js` 里每个字段都是一组候选选择器，容错靠的就是"多组都试"。三个目录里的副本必须同步改，CI 会查（见 [开发](#开发)）。

---

## 新增平台

现在整套东西只有豆包一个平台。真要加下一个，改动面是这样的——大部分是平台无关的，不用碰：

| 要改 | 为什么 |
|---|---|
| `manifest.json` 的 `host_permissions` / `content_scripts.matches` | 新域名 |
| `selectors.js` | 新的 DOM 选择器（输入框、发送、消息气泡、回答正文、信源链接） |
| `extractor.js` | 从新平台的 DOM 里抽结构化数据 |
| `page-hook.js` | 新平台如果是流式渲染，钩子要接新的地方 |
| `background.js` 里的 `CHAT_URL` | 开窗地址 |
| `shared.js` 里的 URL 过滤 / 解包规则 | 平台自己的跳转域名和埋点参数 |

不用改的：`matcher.js`、`url-normalizer.js`、`article-import.js`、`exporter.js`、`store.js`、两个 `dashboard.*`、队列与重试逻辑。

所以更实际的做法是**一个平台一个采集扩展**（`extensions/collect-doubao`、`extensions/collect-xxx`），共享上面那批"不用改"的文件；或者把平台差异抽成一层配置。现在的代码还没抽，别假装已经抽象好了。

---

## 隐私与边界

- **不上报任何数据**。唯一的外网请求在 `url-normalizer.js`：解析平台自己的短链，`fetch` 目标受 `host_permissions` 限制
- **没有远程代码**，没有 `eval`，没打包统计 SDK
- 只操作**你自己登录的账号**：不做多账号并发、不绕过验证、不做请求伪造
- 自动化操作违反平台条款的风险由使用者自负，建议低频、人工在场

---

## 开发

```
extensions/
  collect/  采集（主体，也对外提供 protocolVersion=1 的读取协议）
  match/    匹配（可选，依赖 collect）
  suite/    便利包 = collect + match + 项目层
docs/screenshots/        文档用图
scripts/check-sync.mjs   共享文件一致性检查
.github/workflows/ci.yml
```

**没有构建步骤**，每个目录就是可直接"加载已解压"的扩展，改完刷新扩展即可。

### 重复文件规则

三个包之间有一批文件是**逐字节相同**的副本（历史原因，手动拼装）。改的时候要一起改：

| 文件 | 在哪些目录 |
|---|---|
| `shared.js` `selectors.js` `extractor.js` `content.js` `page-hook.js` `offscreen.html` `offscreen.js` | `collect/` `suite/` |
| `matcher.js` `url-normalizer.js` `article-import.js` `exporter.js` | `match/` `suite/` |

CI 逐字节比对这张表，不同步就报红。本地自查：

```bash
node scripts/check-sync.mjs
```

### CI 检查什么

- 所有 `.js` 通过 `node --check`（`vendor/` 除外）
- 三个 `manifest.json` 能解析、`manifest_version = 3`、有 `name` 和 `x.y.z` 的 `version`
- 上面那张表的文件跨目录一致
- 打 tag 时自动把三个目录分别打包成 zip 作为 artifact

---

## 许可

代码 MIT，见 [LICENSE](LICENSE)。

`vendor/xlsx.full.min.js` 是 [SheetJS](https://sheetjs.com/) 社区版，Apache-2.0，许可证原文在 `vendor/LICENSE`。

## 相关

前一代桌面端工具 [doubao-keyword-collector](https://github.com/yogurt-42/doubao-keyword-collector) 已停止维护（2026-12-14 实测仍可使用），功能轻量化迁到了这里。
