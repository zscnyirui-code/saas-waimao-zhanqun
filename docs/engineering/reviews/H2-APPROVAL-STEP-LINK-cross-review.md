# 独立交叉评审报告：H2-APPROVAL-STEP-LINK

- **评审任务 ID**：`XR-H2-APPROVAL-STEP-LINK`
- **原任务 ID**：`H2-APPROVAL-STEP-LINK`（模块 `H2` / 优先级 `P1`）
- **目标 PR / 合并提交**：PR `#1709` / `cbda07a9103a00b8938e2e38a0c1956d37ecc6e0`（合入提交 `9c3affd98bd19eb78b89698818c4d75db68ebc88`，`2026-12-21T22:31:09Z`）
- **锁测清单**：`.eng/test-locks/locks-h2-approval-step-link-tests.json`
- **评审作者**：`gemini:agy6`（独立异构于实现方 `gemini`）
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 规格与裁定符合度

- `packages/db-repositories/src/extended-ops-and-workflow-repo.ts`（第 384–410 行）在 `recordWorkflowStepAndApprovalInDb` 同一事务内通过 `pg_catalog.pg_attribute` 探测 `approval_request.step_id` 列是否存在（过滤 `attnum > 0 AND NOT attisdropped`）。
- 0201+ 全迁移库场景下将本次插入得到的 `stepRow.id` 写入 `approval_request.step_id`；0001–0006 基础迁移库场景下自动回退至不带 `step_id` 的旧 INSERT 语句，保持向后兼容。
- 不猜补历史审批记录中的空 `step_id`，且未改动工作流外审批可空语义。

## 2. 多租户隔离与权限安全

- INSERT 显式绑定 `tenant_id`、`run_id` 与 `stepRow.id`，与 `0201_h2_workflow.sql` 声明的复合外键 `(tenant_id, step_id) -> workflow_step(tenant_id, id)` 协同形成数据库级跨租户引用防护。
- `pg_catalog.pg_attribute` 探测仅查询系统目录元数据，不接触任何租户业务数据。

## 3. 数据模型/事务与幂等性

- 步骤写入与审批请求写入仍严格处于同一数据库事务 `tx` 内；任一步骤失败（含审批写入异常）整笔回滚，不留孤儿步骤或孤儿审批记录。
- 探测使用 `approval_request'::regclass` 并在事务内实时读取，杜绝跨迁移或重连场景下的陈旧 schema 缓存问题。

## 4. 锁测覆盖率与实跑复核

- **锁测完整性校验**：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-h2-approval-step-link-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- **本地实跑命令**：`./node_modules/.bin/vitest run packages/db-repositories/tests/h2-approval-step-link.test.ts`
- **实跑结果**：`Test Files 1 passed (1)`，`Tests 3 passed (3)`（耗时 `12.93s`，涵盖 0201+ 持久化重连关联、失败整笔回滚及 0001–0006 基础迁移兼容）。

## 5. 双语/Tokens v2/无外泄合规

- 纯数据库仓储层改动，无前端 UI 与文案变更；错误消息仅返回内部状态提示 `failed to insert approval_request`，不泄露 SQL 参数或凭据。

## 6. 结论与余项分级

- **评审结论**：`APPROVED`
- **阻断项**：无。
- **非阻断观察项（低风险）**：每次调用均执行一次 `pg_catalog.pg_attribute` 查询。在审批请求写入频率下性能开销可忽略，且能保证无缓存漂移风险；后续若审批吞吐显著增长，可考虑按连接池维度缓存探测结果。
