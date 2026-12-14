# 参与维护

这是个自用工具，公开出来只是方便别人少踩坑。提东西之前先看这几条。

## 改代码前

1. **先跑一遍自检**

   ```bash
   node scripts/check-sync.mjs            # 共享文件是否同步
   find extensions -name '*.js' -not -path '*/vendor/*' -exec node --check {} \;
   ```

2. **记住重复文件规则**：`matcher.js` / `url-normalizer.js` / `article-import.js` / `exporter.js` 在 `match/` 和 `suite/` 各一份；`shared.js` / `selectors.js` / `extractor.js` / `content.js` / `page-hook.js` / `offscreen.*` 在 `collect/` 和 `suite` 各一份。**改一处必须同步另一处**，CI 会逐字节比对。
3. 没有构建步骤，也没有依赖安装。改完在 `chrome://extensions` 里点刷新就能试。

## 提 issue 时

请带上：

- Chrome / Edge 版本，扩展版本（扩展卡片上有）
- 豆包页面有没有改版（截图里如果选择器对不上，一眼就能看出来）
- 控制台报错：扩展页面的「服务工作线程」→ 点开看 console
- 复现步骤：哪一步、期望什么、实际什么

**不要**贴真实的文章链接、账号昵称、聊天记录原文。脱敏或换成 `example.com`。

## 关于选择器

最常见的失效原因是豆包改版。修的时候把新选择器**加到 `selectors.js` 候选数组的最前面**，不要删旧的——多组候选是容错的基础。改完顺手在 issue 里说清是哪一组失效了。

## 不接受的方向

- 多账号并发、绕验证、模拟真人对抗风控
- 把数据上传到任何服务器
- 引入统计 SDK、远程配置、`eval`
