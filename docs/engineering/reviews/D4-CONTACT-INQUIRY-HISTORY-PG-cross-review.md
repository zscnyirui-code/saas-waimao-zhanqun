# 独立交叉评审报告：D4-CONTACT-INQUIRY-HISTORY-PG

- **评审任务 ID**：`XR-D4-CONTACT-INQUIRY-HISTORY-PG`
- **原任务 ID**：`D4-CONTACT-INQUIRY-HISTORY-PG`（锁测清单 `.eng/test-locks/D4-CONTACT-INQUIRY-HISTORY-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 同联系人其他询盘历史首页列表（`listContactInquiryHistoryInDb`）的单条只读 SQL、严格按 `contact_id` 外键关联（不按邮箱模糊拼接）、实时销售可见性与改派复核、20 条截断前置过滤及 4 字段最小投影实现与锁定验收测试：
- `packages/db-repositories/tests/d4-contact-inquiry-history-pg.test.ts`
- `.eng/test-locks/D4-CONTACT-INQUIRY-HISTORY-PG-tests.json`
- `packages/db-repositories/src/contact-inquiry-history.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D4-CONTACT-INQUIRY-HISTORY-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d4-contact-inquiry-history-pg.test.ts` → `1 passed (1)`、`9 passed (9)`（5369ms）

## 2. 六维必查项核验

### 租户隔离
在单次 `{ tenantId, userId, actor: 'MEMBER', readOnly: true }` 事务内执行单条 SQL（观测语句数 `1`）；严格按 `contact_id` 关联而不按邮箱 `orders@example.test` 跨联系人/跨店匹配，跨租户访问返回空数组 `[]`。

### 权限矩阵
`OWNER`、`VIEWER`、`FINANCE` 可查看全队可见历史；`SALES` 受实时 `sales_sees_own_inquiries_only` 开关与锚点/候选双侧 `assignee_id` 约束（改派后立即生效）；`EDITOR`、停用成员与跨店成员即使针对不存在询盘亦抛出 `forbidden`。

### 幂等性
按 `received_at DESC, created_at DESC, id ASC` 排序并在 `LIMIT 20` 前先剔除锚点、垃圾单、测试单及不可见候选，全同时间戳下按 UUID 升序稳定输出 20 条，且带时区偏移时间统一归化为标准 UTC ISO 字符串。

### 错误处理
不存在、垃圾单（`SPAM`）、测试单（`is_test`）、未关联联系人及单询盘联系人锚点均安全返回 `[]`；空 `tenantId`/`userId`/`inquiryId` 抛出 `invalid_input`。

### 敏感数据
返回值严格投影 `{ id, status, channel, receivedAtIso }` 4 个字段，绝不暴露 `buyer_email`、`buyer_name`、`buyer_phone`、`subject`、`summary_zh` 或 `tags`。

### 规格逐条对照
逐条核对 D4-01 / D4-03 / D2-08 单条只读 SQL、严格外键关联不按邮箱拼接、锚点与候选双侧动态可见性复核、前置过滤后取 20 条、4 字段脱敏投影及权限/UUID 校验六项要求，9 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
