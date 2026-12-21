# 独立交叉评审报告：D2-MEMBER-INBOX-ASSIGNED-CURSOR-PG

- **评审任务 ID**：`XR-D2-MEMBER-INBOX-ASSIGNED-CURSOR-PG`
- **原任务 ID**：`D2-MEMBER-INBOX-ASSIGNED-CURSOR-PG`（锁测清单 `.eng/test-locks/D2-MEMBER-INBOX-ASSIGNED-CURSOR-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 已分配成员询盘收件箱游标分页（`listAssignedMemberInquiryInboxInDb`）的 `20+1` 单条只读查询分页、微秒级时间保序、实时改派感知、成员权限校验与畸形游标拒收实现及锁定验收测试：
- `packages/db-repositories/tests/d2-member-inbox-assigned-cursor-pg.test.ts`
- `.eng/test-locks/D2-MEMBER-INBOX-ASSIGNED-CURSOR-PG-tests.json`
- `packages/db-repositories/src/inquiry-member-assigned-inbox.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D2-MEMBER-INBOX-ASSIGNED-CURSOR-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d2-member-inbox-assigned-cursor-pg.test.ts` → `1 passed (1)`、`7 passed (7)`（4512ms）

## 2. 六维必查项核验

### 租户隔离
每页读取严格通过 `db.asTenant({ actor: 'MEMBER', readOnly: true, tenantId, userId })` 绑定租户与成员身份；同一销售在不同租户（`a` 与 `b`）下独立读取各自名下记录，自动屏蔽 `is_test = true` 探针、`SPAM` 及未分配询盘。

### 权限矩阵
即使 `OWNER` 与 `VIEWER` 等宽权限角色在调用已分配收件箱时也仅返回指派给本人的记录；无读权限的 `EDITOR` 与跨租户成员一律抛出 `forbidden`；成员被置为 `SUSPENDED` 后持旧游标续页亦立即被拒绝。

### 幂等性
61 条记录分 4 页读取每次精确查询 `[21, 21, 21, 1]` 行，无漏行、无重行，且在 `received_at` 与 `created_at` 仅相差 1 微秒时仍保序；恰好 20 条记录时 `nextCursor` 为 `null` 不虚报下一页；既有全店 `listMemberInquiryInboxInDb`（84 条）无回归。

### 错误处理
询盘发生跨成员改派（含位于游标边界之后的记录）时立即反映最新归属；空串、空白、非游标文本及裸 UUID 游标均返回 `invalid_input` 而不静默回退首页；缺失 `tenantId` 或 `userId` 亦抛出 `invalid_input`。

### 敏感数据
每页仅返回 4 字段摘要投影（`id`、`channel`、`status`、`receivedAtIso`），绝不泄漏 `buyer_email` 或正文内容。

### 规格逐条对照
逐条核对 D2-01 / A2-06 单条 SQL `20+1` 微秒游标分页、满页零虚报、宽角色按本人收敛、停用复核、实时改派感知及畸形游标拒收六项要求，7 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
