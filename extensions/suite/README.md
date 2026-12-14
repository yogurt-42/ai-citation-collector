# 豆包采集匹配（傻瓜版）

**推荐入口**。采集 + 匹配合在一个扩展里，装上就能跑完整流程，不需要另一个扩展配合。

- 安装：`chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选这个目录
- 用法、表格格式、常见问题：[根目录 README](../../README.md)
- 内置图文教程：打开工作台右上角「教程」

这个目录包含的独有文件：`project-matcher.js`（项目级串行调度）、`onboarding.js`（首次四步引导）、`tutorial.js` + `tutorial/`（图文教程）。

其中 `matcher.js` / `url-normalizer.js` / `article-import.js` / `exporter.js` 与 `extensions/match` 逐字节相同，`shared.js` / `selectors.js` / `extractor.js` / `content.js` / `page-hook.js` / `offscreen.*` 与 `extensions/collect` 逐字节相同——改记得两边一起改，`node scripts/check-sync.mjs` 会查。
