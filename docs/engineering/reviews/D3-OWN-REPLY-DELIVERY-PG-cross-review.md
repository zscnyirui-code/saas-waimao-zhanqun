# 独立交叉评审报告：D3-OWN-REPLY-DELIVERY-PG

- **评审任务 ID**：`XR-D3-OWN-REPLY-DELIVERY-PG`
- **原任务 ID**：`D3-OWN-REPLY-DELIVERY-PG`（锁测清单 `.eng/test-locks/D3-OWN-REPLY-DELIVERY-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 本人已批准回复最新投递状态投影（`getLatestOwnReplyDeliveryInDb`）的 7 种投递状态与可空 `sentAtIso` 精准投影、按批准人而非草稿作者筛选、单条只读 SQL、实时可见性复核及权限边界实现与锁定验收测试：
- `packages/db-repositories/tests/d3-own-reply-delivery-pg.test.ts`
- `.eng/test-locks/D3-OWN-REPLY-DELIVERY-PG-tests.json`
- `packages/db-repositories/src/own-reply-delivery.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D3-OWN-REPLY-DELIVERY-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d3-own-reply-delivery-pg.test.ts` → `1 passed (1)`、`8 passed (8)`（5106ms）

## 2. 六维必查项核验

### 租户隔离
在单次 `{ tenantId, userId, actor: 'MEMBER', readOnly: true }` 事务内以单条 SQL 同时完成可见性与投递投影查询；跨租户（`second`）、自动回执/转发邮件（`RECEIPT`/`FORWARD`）、`SPAM`、测试单及空记录一律返回 `null`。

### 权限矩阵
严格按当前可见性（实时响应 `sales_sees_own_inquiries_only` 开关与当前 `assignee_id`）及在职 `inquiry.reply` 权限鉴权：`VIEWER`、`FINANCE` 与 `SUSPENDED` 成员即使具备读权限亦抛出 `forbidden`。

### 幂等性
按 `approved_by`（而非草稿作者）筛选，再按微秒级 `approved_at DESC` 加最小 `outbound_message.id ASC` 确定性选取最新记录；准确区分批准入队（`QUEUED`、`sentAtIso: null`）与实际移交服务商（触发器写入 `sent_at`）。

### 错误处理
完整覆盖 `QUEUED`、`SENT`、`DELIVERED`、`BOUNCED`、`COMPLAINED`、`FAILED`（移交前与移交后两种 `sentAtIso`）及 `SUPPRESSED` 七大状态；缺失 `inquiryId`、`userId` 或 `tenantId` 均抛出 `invalid_input`。

### 敏感数据
返回值严格限定在 `{ replyDraftId, status, sentAtIso }` 三字段，绝不暴露服务商名称、`provider_message_id`、邮件正文或失败详情（`failure_reason`）。

### 规格逐条对照
逐条核对 D3-05/06/10 / A2-06 七态与可空投递时间三字段投影、按批准人微秒+ID 排序、单条只读 SQL、自动邮件/垃圾单/测试单屏蔽、实时团队开关复核及权限/UUID 校验六项要求，8 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
