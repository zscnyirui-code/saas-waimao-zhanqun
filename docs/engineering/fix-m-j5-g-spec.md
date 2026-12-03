# FIX-M-J5-G 规格：租户编排停用与重放删除的低级余项

来源：`docs/engineering/reviews/FIX-M-J5-F-cross-review.md` 的低-A、B、C、F。只改 `packages/oss-governance/src/db-governance.ts`（必要时加迁移，但优先不加）。

- **A 停用结果作废**：SUSPEND 步骤在调外部前与写结果前，持租户锁检查“本步骤 `started_at` 之后，同租户是否有成功完成的 RESUME（或新的开户）”；有则判废：不调外部或不写成功映射，步骤记为失败（`last_error` 写固定文案“已被后续恢复取代”），中止该次停用的后续系统，返回 `completed:false`；不写停用审计。与 R2-2（开户/恢复结果作废）对称。
- **B 先后顺序**：生命周期动作之间的先后判断不再依赖事务开始时间 `now()`。取得租户咨询锁之后用 `clock_timestamp()` 写入步骤的 `created_at`/`started_at`（或用单调序列列），使“取锁顺序”即“先后顺序”。复现：停用事务早开始、晚取锁时，旧 RESUME 重放必须被拒（`invalid_state`）。
- **C 补停失败可见**：僵尸结果作废后补停失败时，写一条审计（动作 `TENANT_SUSPEND_BACKFILL_FAILED`，带系统名，不带外部原始报错），返回结果里能区分“补停成功”与“补停失败”（如 `backfillFailedSystems` 数组）。
- **F 重放删除复核留痕**：同号重放已完成删除时的复核补删，每个系统写一条 `provision_run` 步骤（动作 DELETE、幂等键 `delete-recheck:<tenant>:<system>:<sourceRunId>`）并写审计；补删失败的系统名进 `failedSystems`，报错不丢（写 `last_error`，与现有脱敏策略一致）。

测试（非实现方编写并锁定 `.eng/test-locks/locks-fix-m-j5-g-tests.json`）：新文件 `packages/oss-governance/tests/fix-m-j5-g.test.ts`，用 PGlite，覆盖 A、B（可用回拨时间戳等方式模拟倒置）、C、F 各自的失败关闭与正向路径，以及跨租户不受影响。不改已有锁定测试。未在真库验证（PGlite 串行执行，咨询锁并发交错测不到）。
