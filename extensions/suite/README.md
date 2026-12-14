# 采集 + 匹配（便利包）

把主体的采集（`extensions/collect`）和可选的匹配（`extensions/match`）合进一个扩展，**不想管两个扩展就装这个**。

在这个包里，匹配是有项目才走的分支：没有项目时就是纯采集；建了项目、传了文章表，匹配才会跑。所以它同样可以当"只用采集"用。

- 安装：`chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选这个目录
- 用法、表格格式、常见问题：[根目录 README](../../README.md)
- 内置图文教程：打开工作台右上角「教程」

这个目录独有的文件：`project-matcher.js`（项目级串行调度）、`onboarding.js`（首次四步引导）、`tutorial.js` + `tutorial/`（图文教程）。

其中 `shared.js` / `selectors.js` / `extractor.js` / `content.js` / `page-hook.js` / `offscreen.*` 与 `extensions/collect` 逐字节相同，`matcher.js` / `url-normalizer.js` / `article-import.js` / `exporter.js` 与 `extensions/match` 逐字节相同——改记得两边一起改，`node scripts/check-sync.mjs` 会查。
