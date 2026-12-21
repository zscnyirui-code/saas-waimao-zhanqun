# 独立交叉评审报告：D2-ASSIGNED-INBOX-STATUS-PG

- **评审任务 ID**：`XR-D2-ASSIGNED-INBOX-STATUS-PG`
- **原任务 ID**：`D2-ASSIGNED-INBOX-STATUS-PG`（锁测清单 `.eng/test-locks/D2-ASSIGNED-INBOX-STATUS-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 已分配成员询盘收件箱（`listAssignedMemberInquiryInboxInDb`）的六态业务状态筛选（`status`）、游标状态绑定、微秒级确定性分页与成员权限实时复核实现及锁定验收测试：
- `packages/db-repositories/tests/d2-assigned-inbox-status-pg.test.ts`
- `.eng/test-locks/D2-ASSIGNED-INBOX-STATUS-PG-tests.json`
- `packages/db-repositories/src/inquiry-member-assigned-inbox.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D2-ASSIGNED-INBOX-STATUS-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d2-assigned-inbox-status-pg.test.ts` → `1 passed (1)`、`8 passed (8)`（4663ms）

## 2. 六维必查项核验

### 租户隔离
所有读取严格通过 `db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true })` 在当前租户上下文内执行；不同租户（`a` 与 `b`）及不同指派成员间完全隔离，排除 `is_test = true`、未分配与 `SPAM` 询盘。

### 权限矩阵
`SALES`、`OWNER`、`VIEWER` 仅返回当前指派给本人的对应状态询盘，无读权限的 `EDITOR` 与跨租户成员一律抛出 `forbidden`；成员状态变更为 `SUSPENDED` 后，持旧游标续页亦立即被拒绝。

### 幂等性
省略或传入 `status: undefined` 时完全保持 `#869` 的 `v1` 游标字节级兼容；单页查询通过 `20+1` 单条 SQL 在 23 条更新的不匹配行之后仍精确命中目标状态，并按微秒级接收时间、创建时间与 UUID 确定性续页。

### 错误处理
带状态筛选的游标严格绑定至对应状态（即便首页与 `v1` 结果一致也不允许混用），未筛选的 `v1` 游标禁止用于状态筛选查询；非法状态（`null`、`SPAM`、小写、尾随空格、未知枚举、非标量）一律抛出 `invalid_input`；当游标边界行状态变更或改派他人时，续页按当前库态准确收敛。

### 敏感数据
查询结果严格维持 `id`、`status`、`channel`、`receivedAtIso` 4 字段最小投影，不返回 `buyer_email` 或询盘正文等敏感字段。

### 规格逐条对照
逐条核对 D2-01 / A2-06 六态筛选支持、v1 游标向后兼容、筛选游标强绑定、非法状态拒收、成员权限复核及边界行变动容错六项要求，8 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
