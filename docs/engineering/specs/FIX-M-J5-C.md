# FIX-M-J5-C 行为约定（M-J5 修复后安全审查余项）

适用代码：`packages/oss-governance/src/db-governance.ts`（`createPgOssGovernanceService`）。
已有方法签名不变；新增一个可选构造参数和一个方法。测试运行在 PGlite 上，未在真库验证。
已锁定的 `packages/oss-governance/tests/*.test.ts` 一律不改，新行为必须与它们同时成立（特别是
`fix-m-j5-round4.test.ts` M2b：开户崩溃后、租约内用同一 requestId 重跑必须能完成）。

## C1 步骤接管与结果围栏（防并发重复执行写乱结果）

- 重入一个 RUNNING 步骤（不论租约是否过期）一律视为“接管”：attempts 加一、started_at 刷新为数据库 now()
  （实现可先置 FAILED 再置 RUNNING）。外部调用沿用该步骤原有的幂等键，不换新键。
- 结果写入按 attempts 围栏：记结果时步骤已不是 RUNNING，或 attempts 已不等于本次开始时拿到的值（被别的执行接管），
  本次执行不写结果、不改映射、不抛原始数据库错误：
  - 开户：该系统在返回的 steps 里记为 `status: 'RUNNING'`，`error` 含“接管”，`completed: false`；
  - 停用、恢复、删除：该系统记入 `failedSystems`，`completed: false`。
- 后接管的那次执行正常完成；同一系统最终只有一条有效映射，步骤 SUCCEEDED、external_ref 是接管者的结果。

## C2 删除遇到组件不在采用或退出状态

- 某受管系统的组件状态不是 ADOPTED / RETIRED（如 CANDIDATE、REJECTED）时，删除不抛错、不中途回滚：
  该系统记入 `failedSystems`，不调用它的 `purgeTenantData`，不建它的 DELETE 步骤；其余系统照常清理并各自提交。
  `completed: false`，不写 `j5.tenant.deleted` 审计。
- 组件改回 RETIRED 或 ADOPTED 后，用同一 requestId 重跑删除可以完成（`completed: true`，删除审计只一条）。

## C3 重复开户与外部孤儿对象

- 本租户该系统已有 ACTIVE 映射时，用新的 requestId 开户：不调用该系统的 `provisionTenant`；
  步骤直接记 SUCCEEDED，external_ref 等于已有映射的外部编号；映射不变。
- 已有 SUSPENDED 映射时：不调用外部，该系统步骤 FAILED，error 含“停用”；`completed: false`。
- 外部调用期间另一次开户先为同一系统建好了映射，而本次外部返回的编号与之不同：本次步骤 FAILED，
  last_error 含本次返回的孤儿编号；写一条 `j5.tenant.orphan_detected` 审计，metadata 含
  `system`、`orphanExternalId`、`existingExternalId`、`requestId`；已有映射不变。返回编号相同则按成功处理。

## C4 编排请求的租户与动作核对没有并发窗口；数据库错误映射为 AppError

- 建步骤的事务里，先按 requestId 取咨询锁，再核对该 requestId 没有被别的租户或别的动作用过，然后才插入。
  这样“核对通过后、插入前”另一租户用同一 requestId 先插入的情况，也会得到
  `AppError('idempotency_conflict')`，并且本次不留任何步骤、不调外部。
- 触发器拒绝（SQLSTATE P0001）映射为 `AppError('invalid_state')`，唯一约束冲突（23505）映射为
  `AppError('idempotency_conflict')`；不让 pg/PGlite 原始错误外冒。
- 租户级咨询锁的键改用 64 位哈希（`hashtextextended`），降低不同租户之间的碰撞排队。

## C5 成功审计去重只认系统写入方

- `j5.tenant.provisioned / suspended / resumed / deleted` 的“同一请求只写一次”去重，只认
  `actor_type = 'SYSTEM'` 且 `staff_id` 为系统员工账号（`SYSTEM_STAFF_ID`）写的行。
  商户角色向本租户 audit_log 预先伪造的同名行（含伪造 actor_type 'SYSTEM'），既不压掉平台审计，也不当作墓碑。

## C6 删除同号重跑收敛（R3）

- 删除各系统步骤都已成功、但仍有非 DELETED 映射时：第一次返回 `completed: false` 且这些系统列在 `failedSystems`（不能为空）。
- 同一 requestId 重跑：对这些系统再清理并复核；复核无数据就把残留映射置 DELETED（last_run_id 指向该系统那一步 DELETE），
  `completed: true`，删除审计只一条。

## C7 恢复覆盖停用过但没有映射的系统（R6）

- 恢复的目标 = 本租户有非 DELETED 映射的系统 ∪ 本租户有成功 SUSPEND 步骤的系统（组件须为 ADOPTED）。
- 没有映射的系统也调用外部恢复，建 RESUME 步骤并在成功后记 SUCCEEDED，列入 `updatedSystems`；不新建映射。

## C8 运营收尾：放弃过期租约的 RUNNING 步骤

- 新方法 `abandonStaleSteps(ctx: PlatformCtx, { tenantId, requestId, action, reason })`：
  把本租户、本请求、本动作下租约已过期（started_at 早于 now() 15 分钟）的 RUNNING 步骤置 FAILED，
  last_error 含“放弃”和 reason；返回 `{ abandonedSystems: string[] }`。reason 去空白后为空抛 `invalid_input`。
  租约内的 RUNNING 步骤、别的租户、别的请求一律不动。有放弃时写一条 `j5.step.abandoned` 审计。
- 典型用途：系统退役后残留的 RUNNING 开户步骤被放弃后，用原 requestId 重跑开户可以 `completed: true`。

## C9 外部调用超时短于租约

- `createPgOssGovernanceService({ db, suite, externalCallTimeoutMs? })`：每次外部调用（开户、停用、恢复、清理、复核）
  都有超时，默认 5 分钟；传入值必须是正数且小于 15 分钟租约，否则构造时抛 `invalid_input`。
- 超时按该系统失败处理：步骤 FAILED，last_error 含“超时”；其余系统照常。
- 说明：超时只让编排不再等待，不能撤回已经发出的外部请求；适配器自身的请求超时也应短于租约（写在适配器约定里，随适配器改动另行落实）。
