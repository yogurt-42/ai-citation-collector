# 安全说明

## 这个扩展做什么、不做什么

- 只操作**你自己已登录**的豆包网页（`www.doubao.com/chat/*`）
- 所有数据存在本机 `chrome.storage.local`，**没有服务器，没有账号，没有遥测**
- 全仓库唯一的外网请求在 `url-normalizer.js`：把抖音 `v.douyin.com` 短链解析成真实链接，`fetch` 目标受 `host_permissions` 约束
- 不加载远程代码，不含 `eval` / `new Function`，`vendor/` 里只有用于读写 Excel 的 SheetJS

## 权限都是干什么的

| 权限 | 原因 |
|---|---|
| `storage` / `unlimitedStorage` | 存项目、批次、采集到的回答与信源 |
| `tabs` / `windows` / `scripting` | 在后台小窗里打开豆包对话页并注入采集脚本 |
| `alarms` | service worker 会被休眠，队列和看门狗要靠闹钟唤醒 |
| `downloads` | 导出 Excel / ZIP |
| `notifications` / `offscreen` | 跑完、需要处理时提醒（提示音需要 offscreen 文档） |
| `management` | **仅模块版（`extensions/match`）**：按名字发现"豆包批量采集"扩展并握手 |

`management` 只在模块版出现。傻瓜版（`extensions/suite`）不需要它，权限更小。

## 报告问题

发现数据外泄、注入风险、凭据泄露之类的问题，请**不要开公开 issue**，直接通过仓库主页的联系方式私下说。

## 已知风险（不算漏洞）

- 依赖豆包页面 DOM，改版会失效——这是设计代价，不是安全问题
- 自动化操作可能违反平台条款，风险自负
- 卸载扩展会清空本地数据（`chrome.storage.local` 随扩展删除），务必先导出
