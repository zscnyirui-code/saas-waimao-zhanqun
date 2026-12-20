# 独立交叉评审报告：A6-INBOX-MARK-READ

- **评审任务 ID**：`XR-A6-INBOX-MARK-READ`
- **原任务 ID**：`A6-INBOX-MARK-READ`（锁测清单 `.eng/test-locks/A6-INBOX-MARK-READ-tests.json`）
- **实现作者**：`codex`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅站内通知首次已读时间仓储实现与锁定验收测试：
- `packages/db-repositories/tests/a6-inbox-mark-read.test.ts`
- `.eng/test-locks/A6-INBOX-MARK-READ-tests.json`
- `@platform/db-repositories/notification-read-state`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/A6-INBOX-MARK-READ-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/a6-inbox-mark-read.test.ts` → `1 passed (1)`、`4 passed (4)`（5.48s）

## 2. 六维必查项核验

### 租户隔离
`createNotificationReadState` 在租户成员上下文（`actor: 'MEMBER'`）下执行；跨租户通知（`foreign`）、同租户同事通知（`colleague`）与不存在通知（`missing`）均统一返回 `null`，且原始 `read_at` 保持 `NULL` 不被篡改。

### 权限矩阵
成员停用（`membership.status = 'SUSPENDED'`）后无法标记其本人历史未读通知，返回拒绝或 `null` 且数据库中 `read_at` 仍为 `NULL`；普通只读成员（`VIEWER`）可标记本人名下站内通知。

### 幂等性
同一未读通知在并发 `Promise.all` 重试及新开仓储实例重复调用时，均返回完全一致的首次 `readAt`（ISO UTC），不覆盖既有首次阅读时间；已有阅读时间的通知直接返回原时间，且不会触发或产生站外 `notification_delivery` 投递记录。

### 错误处理
不存在编号、无权访问编号及跨租户编号统一返回 `null`，避免暴露他人或他租户通知存在性。

### 敏感数据
接口仅返回通知 ID 与 `readAt` 时间戳，不回显通知正文或敏感用户元数据。

### 规格逐条对照
逐条核对 A6-01 首次阅读落库、并发幂等、不触发站外送达、同事/跨租户隔离与停用成员拦截五项要求，4 项 PostgreSQL（PGlite 迁移 0100–0154）锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
