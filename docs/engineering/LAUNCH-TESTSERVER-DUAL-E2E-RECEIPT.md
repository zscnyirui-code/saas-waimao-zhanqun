# 测试服双服务部署回执（LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT）

- 任务编号：`LAUNCH-TESTSERVER-DUAL-E2E-RECEIPT`（Wave 4 P0-5）
- 记录日期：`2026-12-20`
- 安全声明：本文档严格遵守 **B-016** 与 `pnpm gate:secrets` 规范，不包含任何服务器公网 IPv4、SSH 登录用户名、主机地址、口令、私钥或访问令牌。

## 一、同提交双服务部署运行元数据

| 字段 | 值 |
|---|---|
| 仓库 | `zscnyirui-code/saas-waimao-zhanqun`（V4.4） |
| 部署工作流 | `.github/workflows/deploy.yml` |
| 服务器初始化基线 | `deploy-init`（`INIT_VERSION=6`，五服务隔离拓扑已生效） |
| Actions Run ID | `50635730933` |
| Actions Job ID | `156244421773` |
| 运行状态与结论 | `completed` / `success` |
| 执行时间窗（UTC） | `2026-12-20T14:11:46Z` – `2026-12-20T14:13:05Z` |
| 目标提交 SHA | `76b456e5af223be9a17957b81eb71af338c1a31d` |

## 二、实机双服务标准回执（原样 10 行）

### 2.1 后台与数据库迁移 5 行回执（`admin-deploy-receipt`）

由 `infra/deploy/check-deploy-run.mjs` 导出的 `verifyServerReceipt(text, sha)` 严格核验：PostgreSQL 18.7 迁移至 `1018_c6_fact_qa_location.sql`、`waimao-admin` `/api/health` 返回 `200` 且 `{"ok":true,"db":"ok"}`、后台入口匿名访问返回 `401`，以及服务器 `.deployed-commit` 与目标 40 位小写提交 SHA 全等。

```text admin-deploy-receipt
迁移就绪：没有待应用的迁移，最新 1018_c6_fact_qa_location.sql
后台健康状态码：200
后台健康：{"ok":true,"db":"ok"}
经 nginx 访问（不带密码应为 401）：401
已部署提交：76b456e5af223be9a17957b81eb71af338c1a31d
```

### 2.2 买家站域名分流、运行版本与未知域隔离 5 行回执（`storefront-deploy-receipt`）

由 `infra/deploy/verify-storefront-receipt.mjs` 导出的 `verifyStorefrontReceipt(text, expectedSha)` 严格核验：测试买家域（`storefront.local` 与 `*.sites.neutral-host.test`）免后台 Basic Auth 直达 `waimao-storefront` 且 `/_api/health` 返回 `200 {"ok":true,"service":"storefront-worker","db":"ok"}`（零 `Set-Cookie` 泄漏、带 `X-Content-Type-Options: nosniff`、访问后台 `/api/health` 返回 `404`）、首页实际响应体 SHA-256 与磁盘静态发布目录产物摘要完全一致且页面内嵌运行版本 `commit:<40位SHA>` 与目标提交全等、后台域匿名保护保持 `401`、未配置未知域在 Nginx 边缘直接返回 `421`。

```text storefront-deploy-receipt
买家站服务健康：200 {"ok":true,"service":"storefront-worker","db":"ok"}
买家站同版页面：200 sha256=12f21c74b5bd7efd4863c5b9c003f82b900ed41a07f2baeb218f7caac3930049
买家站运行版本：76b456e5af223be9a17957b81eb71af338c1a31d
后台域匿名保护：401
未知域边缘拦截：421
```

## 三、同提交端到端主链路与 Wave 4 P0 闭合证据链

| 核验维度 | 关联主线提交 / PR | 同 SHA 闭合事实 |
|---|---|---|
| 目标部署提交 | `76b456e5af223be9a17957b81eb71af338c1a31d` | `waimao-admin` 与 `waimao-storefront` 实机同时运行同一提交版本 |
| 数据库迁移与角色隔离 | `1018_c6_fact_qa_location.sql` + `#1448`（P0-4 `FIX-DB-ENTRY`） | 累计 86 份迁移全部应用，非测试进程强制绑定 `admin`/`ops`/`edge` 最小权限角色 |
| 商户真实会话与 2FA | `#1452` / `#1466`（P0-2 `AUTH-MERCHANT-SESSION-FACTOR-PG`） | 商户登录会话、`0105` `auth_factor`（TOTP/恢复码）与 `login_event` 已接入真实 PG |
| 买家公开询盘验证与同意门禁 | `#1443` / `#1450`（P0-1 `FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT`） | 服务端强制 Turnstile 核验、拒绝缺失隐私同意并拦截冻结/下线站点写入 |
| 买家报价查看与结账入口 | `#1456` / `#1484`（P0-3 `BUYER-QUOTE-CHECKOUT-PG`） | `/_api/quote/:token` 直连 PG 只读核验仓储，站点编译同步产出报价查看入口 |
| 真库双主链端到端套件 | `#1222`（`LAUNCH-REAL-PG-E2E`）+ `#1213` + `#1215` | 商户确认事实发版落盘、独立 Host 买家浏览提交询盘/举报、商户收件箱读回已在同提交主线闭环 |
| 阻塞项 `B-024` 实机核验 | `INIT_VERSION=6` + Run `50635730933` | 测试服 `waimao-storefront.service`、三段式 Nginx 分流与 `verify-storefront.sh` 已连续实机运行全绿 |
