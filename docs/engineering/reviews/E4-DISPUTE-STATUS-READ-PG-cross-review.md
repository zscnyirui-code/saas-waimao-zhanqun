# 独立交叉评审报告：E4-DISPUTE-STATUS-READ-PG

- **评审任务 ID**：`XR-E4-DISPUTE-STATUS-READ-PG`
- **原任务 ID**：`E4-DISPUTE-STATUS-READ-PG`（锁测清单 `.eng/test-locks/E4-DISPUTE-STATUS-READ-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 已知争议单持久化状态只读查询（`getDisputeStatusInDb`）实现与锁定验收测试：
- `packages/db-repositories/tests/e4-dispute-status-read-pg.test.ts`
- `.eng/test-locks/E4-DISPUTE-STATUS-READ-PG-tests.json`
- `packages/db-repositories/src/dispute-status.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/E4-DISPUTE-STATUS-READ-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/db-repositories exec vitest run tests/e4-dispute-status-read-pg.test.ts` → `1 passed (1)`、`7 passed (7)`（6952ms）

## 2. 六维必查项核验

### 租户隔离
在单次只读成员事务（`actor: 'MEMBER', readOnly: true`）中通过 `tenant t JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'` 与 `LEFT JOIN dispute d ON d.tenant_id = t.id AND d.id = $3` 强绑定租户；跨租户查询（`active` 查 `onboarding` 争议或反之）及不存在 ID 均返回 `null`，不泄露跨店状态。

### 权限矩阵
SQL 层显式要求 `t.status IN ('ONBOARDING', 'ACTIVE')` 及 `app_member_can(t.id, 'refund.create', 'read')`，仅放行本租户活跃财务/所有者权限（`OWNER`/`FINANCE`）；`ADMIN`/`EDITOR`/`SALES`/`VIEWER`、外店成员、停用成员及 `SUSPENDED` 租户均稳定抛出 `forbidden`，与有权限但未命中的 `null` 明确区分。

### 幂等性
查询仅执行 1 条只读 SQL 且不改变任何表行（`xmin`、`payment_event`、`refund`、`ledger_entry`、`workflow_run` 快照全零变更）；已过截止时间的 `OPEN` 争议保持原存储状态不擅自改写，且完整如实反映 `SUBMITTED -> WON` 与直接 `OPEN -> LOST` 的 `evidenceSubmittedAtIso` / `closedAtIso` 时间戳（统一转为 UTC ISO 字符串）。

### 错误处理
入口使用 `assertUuidInput` 校验 `tenantId`、`userId` 与 `disputeId`，空串与非法 UUID 均抛出 `AppError('invalid_input')`；非活跃成员异常统一映射为 `AppError('forbidden')`。

### 敏感数据
返回类型 `DisputeStatus` 严格仅投影 5 个字段 `{ id, status, evidenceDueAtIso, evidenceSubmittedAtIso, closedAtIso }`，不暴露 `provider_dispute_id`、`evidence_checklist` 证据引用/备注、争议金额或原因码。

### 规格逐条对照
逐条核对 E4-04 / A2-02 / A2-05 单次只读查询、过期 `OPEN` 原样保真、四态（`OPEN`/`SUBMITTED`/`WON`/`LOST`）与无截止日 `null` 表达、`ONBOARDING` 租户支持、财务读权限矩阵及 UUID 校验全部要求，7 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
