# 独立交叉评审报告：D2-MEMBER-INBOX-PG

- **评审任务 ID**：`XR-D2-MEMBER-INBOX-PG`
- **原任务 ID**：`D2-MEMBER-INBOX-PG`（锁测清单 `.eng/test-locks/D2-MEMBER-INBOX-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 成员询盘收件箱（`listMemberInquiryInboxInDb`）在全量迁移与受限 `admin` 数据库入口下的 4 字段摘要投影、角色权限矩阵、`sales_sees_own_inquiries_only` 动态生效、成员停用恢复及非法输入校验实现与锁定验收测试：
- `packages/db-repositories/tests/d2-member-inbox-pg.test.ts`
- `.eng/test-locks/D2-MEMBER-INBOX-PG-tests.json`
- `packages/db-repositories/src/inquiry-member-inbox.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D2-MEMBER-INBOX-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d2-member-inbox-pg.test.ts` → `1 passed (1)`、`8 passed (8)`（5557ms）

## 2. 六维必查项核验

### 租户隔离
每次调用仅开启单个绑定 `{ tenantId, userId, actor: 'MEMBER', readOnly: true }` 的只读成员事务；同一用户在租户 `a`（`SALES`）与租户 `b`（`VIEWER`）独立计算可见范围，跨租户与 `is_test = true` 探针、`SPAM` 隔离记录均严格不可见。

### 权限矩阵
`OWNER`、`VIEWER`、`FINANCE` 可查看全量合法摘要；当 `sales_sees_own_inquiries_only = true` 时 `SALES` 仅见指派给自己的记录，动态切换为 `false` 后立即可见全量，恢复 `true` 后即时收紧；无读权限的 `EDITOR` 与非本租户成员一律抛出 `forbidden`；成员被置为 `SUSPENDED` 后立即丧失权限，恢复 `ACTIVE` 后还原。

### 幂等性
确定性排序规则（按 `received_at DESC`、`created_at DESC`、`id ASC`，含带时区偏移时间标准化为 UTC ISO）在多角色多次读取中稳定输出完全一致的顺序。

### 错误处理
明确区分有权限但为空列表（`[]`）与无权限/缺失成员关系（`forbidden`）；缺失 `tenantId` 或 `userId` 时稳定抛出 `invalid_input`。

### 敏感数据
即便库中存在 `buyer_name`、`buyer_email`、`buyer_phone`、`buyer_company`、`subject`、`summary_zh`、`tags` 与 `translations` 等敏感与富文本字段，返回投影仍严格限定在 `id`、`status`、`channel`、`receivedAtIso` 4 字段，零额外泄漏。

### 规格逐条对照
逐条核对 D2-01 / A2-06 / D1-07 最小摘要投影、单只读事务、跨租户独立权限、`sales_sees_own_inquiries_only` 实时生效、停用恢复及空参数拒收六项要求，8 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
