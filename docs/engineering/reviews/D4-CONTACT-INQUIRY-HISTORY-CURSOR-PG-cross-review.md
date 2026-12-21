# 独立交叉评审报告：D4-CONTACT-INQUIRY-HISTORY-CURSOR-PG

- **评审任务 ID**：`XR-D4-CONTACT-INQUIRY-HISTORY-CURSOR-PG`
- **原任务 ID**：`D4-CONTACT-INQUIRY-HISTORY-CURSOR-PG`（锁测清单 `.eng/test-locks/D4-CONTACT-INQUIRY-HISTORY-CURSOR-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 联系人关联询盘历史游标分页（`listContactInquiryHistoryPageInDb`）的单条 20+1 只读查询、微秒级 `received_at DESC, created_at DESC, id ASC` 稳定排序、游标零授权实时复核锚点与边界行动态改派/垃圾过滤、无隐私游标载荷及权限校验实现与锁定验收测试：
- `packages/db-repositories/tests/d4-contact-inquiry-history-cursor-pg.test.ts`
- `.eng/test-locks/D4-CONTACT-INQUIRY-HISTORY-CURSOR-PG-tests.json`
- `packages/db-repositories/src/contact-inquiry-history.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D4-CONTACT-INQUIRY-HISTORY-CURSOR-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d4-contact-inquiry-history-cursor-pg.test.ts` → `1 passed (1)`、`9 passed (9)`（6226ms）

## 2. 六维必查项核验

### 租户隔离
每次翻页均在单次 `{ tenantId, userId, actor: 'MEMBER', readOnly: true }` 事务内以单条 SQL 取 `20 + 1` 行（观测返回行数 `[21, 21, 1]`）；跨租户调用相同锚点询盘稳定返回 `{ items: [], nextCursor: null }`，且不影响既有 `listContactInquiryHistoryInDb` 首页 20 条接口。

### 权限矩阵
绝不从游标派生可见性：翻页时重新校验锚点询盘归属、实时 `sales_sees_own_inquiries_only` 开关、成员活跃状态与 `inquiry.view` 权限；锚点改派或标记为 `SPAM` 后立即返回空页，`EDITOR`、跨店 `VIEWER` 与 `SUSPENDED` 成员（含持有效游标续页）均抛出 `forbidden`。

### 幂等性
严格按微秒级 `received_at DESC, created_at DESC, id ASC` 稳定分页，恰好剩余 20 条可见记录时 `nextCursor` 精准为 `null`（不虚报下一页）；当边界行被改派或标记为 `SPAM` 时无缝跳过并持续向后分页不丢行不重行。

### 错误处理
拒绝同联系人不同锚点复用游标、空串/空白/畸形游标、裸 UUID 及缺失 `inquiryId`/`userId`/`tenantId`，统一抛出 `invalid_input`；未关联联系人、测试单、垃圾单及他店锚点安全返回空页。

### 敏感数据
返回值严格限定 `{ id, status, channel, receivedAtIso }` 四字段；对 `nextCursor` 原文及 Base64URL 解码内容全量扫描，确认绝不包含买家邮箱、姓名、正文、`contact_id` 或 `externalRef`。

### 规格逐条对照
逐条核对 D4-01/03 / D2-08 / A2-06 单条 20+1 只读游标分页、微秒级双时间+UUID 稳定序、游标零授权与动态可见性复核、跨边界改派续页、无隐私游标及畸形游标/锚点不匹配校验六项要求，9 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
