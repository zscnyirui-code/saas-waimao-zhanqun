# 独立交叉评审报告：FU-M-J5-G-TAIL

- **评审任务 ID**：`XR-FU-M-J5-G-TAIL`
- **被评审任务**：`FU-M-J5-G-TAIL`（租户生命周期编排收尾：过期停用回执补偿、步骤 `started_at` 真实执行时钟、重放删除留痕及单系统补删租约归属）
- **评审日期**：2026-12-14
- **评审结论**：`APPROVED`（未发现高/中级缺陷，记录 1 项非阻塞低级观察，无需登记修复分片）
- **核心核查文件**：
  - `packages/oss-governance/src/db-governance.ts`
  - `packages/oss-governance/src/repair-attempt.ts`
  - `packages/oss-governance/tests/fu-m-j5-g-tail.test.ts`
  - `packages/oss-governance/tests/fu-m-j5-g-tail-repair-attempt.test.ts`

## 1. 租户隔离
- 所有 `provision_run` 写入、查询与租户映射检查均绑定 `tenant_id` 并通过 `db.asSystem` / `db.asPlatform` 作用域执行，删除重放与残留复核严格限定在目标租户内部。
- 租户 `SUSPEND` 与 `RESUME` 冲突补偿仅影响当前租户的单个受影响系统映射（如 `umami`），不会波及同实例其他租户。
- **结论**：通过。

## 2. 权限矩阵
- 平台操作（`listTenantMappings`、`seedComponentRegistry`）经 `db.asPlatform(staff, ...)` 执行并校验运营账号角色（`OPERATIONS`）；后台编排经 `db.asSystem(ctx, ...)` 执行，权限边界清晰。
- `repair-attempt.ts` 的 `planRepairAttempt` / `mayFinalizeRepairAttempt` 严格校验 `attempt` 归属权，阻止过期或未领取的旧尝试回写终态。
- **结论**：通过。

## 3. 幂等性
- **重放删除正向对照（F0）**：无残留时重复调用 `deleteTenantSystems` 不触发外部清理 `purgeTenantData`，且不追加多余 `provision_run` 记录。
- **二次残留补清与干净重放（F2）**：前次补清成功后再次出现残留时，本轮成功独立留痕且保留历史成功记录不变；随后干净重放不再追加新步骤。
- **单系统补删租约边界（`repair-attempt.ts`）**：租约到期前及恰好等于 `expiresAtMs` 均返回 `{ kind: 'busy' }`；严格超期后（`expiresAtMs + 1`）或已失败状态才分配下一个 `attempt`；已 `SUCCEEDED` 的终态步骤永不重新打开（返回 `{ kind: 'done' }`）。
- **结论**：通过。

## 4. 错误处理
- **过期停用回执补偿（A）**：当 `SUSPEND` 回执晚于已确认的 `RESUME` 时，编排返回 `completed: false`，保持映射 `ACTIVE`，并确保外部系统已恢复或留下 `PENDING`/`FAILED` 的 `RESUME`/`RECONCILE` 可重试步骤。
- **删除复核与补清失败留痕（F1 / F3）**：首次状态检查抛错（F1）或二次补清 `purgeTenantData` 失败（F3）时，均返回 `completed: false`、`failedSystems` 包含目标系统，且独立写入带非空 `last_error` 的 `FAILED` 记录而不篡改历史 `SUCCEEDED` 记录。
- **结论**：通过。

## 5. 敏感数据
- `provision_run.last_error` 与编排返回仅记录系统名、状态与清洗后的错误摘要，不落盘租户业务明文或外部系统凭据。
- **结论**：通过。

## 6. 规格逐条对照
- 对照 `FU-M-J5-G-TAIL` 全部收尾要求：
  1. 写结果前判废且外部已停、映射仍 `ACTIVE` 时补恢复或留可重试步骤（用例 A）：已满足。
  2. 步骤 `started_at` 记录实际转为 `RUNNING` 的 `clock_timestamp()` 而非事务开始时间（用例 B）：已满足。
  3. 重放删除首次复核抛错（F1）、复核成功后再现残留（F2）、本轮补删失败（F3）及无残留对照（F0）：已全部满足。
  4. 纯函数级单系统补删租约与 `attempt` 归属判定（`planRepairAttempt` / `mayFinalizeRepairAttempt`）：已由 `fu-m-j5-g-tail-repair-attempt.test.ts` 完整锁定。
- **结论**：通过。

## 遗留低级观察（非阻塞）
1. `packages/oss-governance/tests/fu-m-j5-g-tail.test.ts` 当前在 PGlite 与本地适配器上运行（文件头已显式注明），上线前建议随 D 赛道真库端到端演练一并在真实 PostgreSQL 实例中复验 `clock_timestamp()` 触发器行为。
