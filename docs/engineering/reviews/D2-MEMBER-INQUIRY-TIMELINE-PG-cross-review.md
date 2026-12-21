# 独立交叉评审报告：D2-MEMBER-INQUIRY-TIMELINE-PG

- **评审任务 ID**：`XR-D2-MEMBER-INQUIRY-TIMELINE-PG`
- **原任务 ID**：`D2-MEMBER-INQUIRY-TIMELINE-PG`（锁测清单 `.eng/test-locks/D2-MEMBER-INQUIRY-TIMELINE-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 成员询盘事件时间线（`listMemberInquiryTimelineInDb`）的单条只读查询、3 字段最小事件投影、实时归属/团队可见性复核、微秒级前 20 条截断及权限边界实现与锁定验收测试：
- `packages/db-repositories/tests/d2-member-inquiry-timeline-pg.test.ts`
- `.eng/test-locks/D2-MEMBER-INQUIRY-TIMELINE-PG-tests.json`
- `packages/db-repositories/src/inquiry-member-timeline.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D2-MEMBER-INQUIRY-TIMELINE-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d2-member-inquiry-timeline-pg.test.ts` → `1 passed (1)`、`9 passed (9)`（5841ms）

## 2. 六维必查项核验

### 租户隔离
读取严格通过单个 `{ tenantId, userId, actor: 'MEMBER', readOnly: true }` 事务与单条业务 SQL 语句执行；跨租户查询（`a` 查 `b` 或 `b` 查 `a`）一律返回空数组，绝不泄漏他租户事件。

### 权限矩阵
`OWNER`、`VIEWER`、`FINANCE` 可跨作者读取本租户合法询盘时间线；询盘改派给新销售后原销售立即不可见、新销售立即可见；切换 `sales_sees_own_inquiries_only` 开关实时影响未分配与同事询盘的可见性（但始终屏蔽 `is_test = true` 探针）；`EDITOR`、无成员关系及 `SUSPENDED` 成员一律抛出 `forbidden` 并在恢复后还原。

### 幂等性
按原始微秒时间戳倒序加 `id ASC` 排序并先截断至最新 20 条再格式化为 UTC 毫秒 ISO，确保重复读取顺序与集合完全确定。

### 错误处理
不存在的询盘、`SPAM`、测试探针及无事件正常询盘统一返回空数组 `[]`（避免存在性探测泄漏）；缺失 `tenantId`、`userId` 或 `inquiryId` 时统一抛出 `invalid_input`。

### 敏感数据
每条时间线记录严格仅返回 `id`、`type`、`createdAtIso` 3 个字段，绝不暴露操作人 `actorId`、备注 `payload` 或买家联系方式。

### 规格逐条对照
逐条核对 D2-02 / A2-06 单条 SQL 最小投影、跨租户隔离、改派与团队开关实时复核、微秒级前 20 条截断、空态统一防探测及权限/参数校验六项要求，9 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
