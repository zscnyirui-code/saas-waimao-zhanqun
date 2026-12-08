# 交叉评审报告：FIX-M-J5-F · 停用不可被开户绕过、停用与开户/恢复互斥、僵尸步骤补停、删除重放复核

- 任务编号：`FIX-M-J5-F`
- 实现作者（actor）：`claude.project-thread-0zpn2c`
- 评审作者（actor）：`claude.project-thread-du7ewm-g`
- 评审结论：`APPROVED`（无高、中级发现；低级 7 条，A、B、C、F 登记跟进 FIX-M-J5-G）

评审范围：PR #52 合入的实现提交 `021bf58`、`2463422`、`4862e31`，只改 `packages/oss-governance/src/db-governance.ts`；三轮锁定测试在另外的提交 `db17b72`、`8649358`、`8b41062`，实现提交没有碰测试。在 `main`（`880dbf7`）上复核，对照 `docs/engineering/reviews/FIX-M-J5-cross-review.md` 的 N1、N2、N3。评审方是另一个 Claude 云端会话（分支 `claude/project-thread-du7ewm-g`，非实现分支），加一个独立的只读安全审查子代理。未改动任何实现与测试。**未在真库验证**（PGlite 串行执行所有事务，咨询锁的真实并发交错测不到）。

## 必查六维清单（J2-04）

- [x] **租户隔离**：没有新表和新迁移，沿用 `0145` 的强制 RLS、平台角色收回 DELETE、商户角色无权限。新增 SQL 逐条核过都带 `tenant_id`，联表按租户对齐（`db-governance.ts:421-485`、`:583-645`）；`retryBackfillSuspend`、`failStep` 只按本租户查出的 id 改。跨租户由锁定测试 N1-d、N2-c、N3-a 实测拦截。
- [x] **权限矩阵**：服务层仍只走 `asSystem`（`app_platform`），商户角色无权限，没有变化。
- [x] **幂等性**：同号重放已完成的删除会复核外部状态（`:1516`）；旧 RESUME 在新停用之后重放被拒（`:497`），旧 SUSPEND 在成功 RESUME 之后重放被拒（`:1114`）；补停幂等键 `suspend-backfill:<tenant>:<system>:<sourceRunId>` 受 `UNIQUE(system, idempotency_key)` 约束。余下低级 A、B 是先后顺序判断的缺口。
- [x] **错误处理**：失败关闭，拒绝发生在建步骤和调外部之前，新增拒绝路径一律 `AppError('invalid_state')`，请求号归属冲突沿用 `idempotency_conflict`。僵尸结果作废时补停，补停失败留可重试步骤，中止后续系统、不报完成（`:1048-1067`、`:1239-1251`）。余下低级 C、E。
- [x] **敏感数据**：不涉及新的个人数据；`last_error` 原样保存适配器报错（`:596`、`:656`），属原有低级建议。测试只用占位值和 sandbox。
- [x] **规格逐条对照**：J5-08（逐系统执行、可重试）满足；J5-09 与模块验收“删除后每个系统查不到数据”由 N3 加强，但重放补删不留 `provision_run`/审计（低级 F）。三份锁定清单指纹核验通过，实现提交未改测试。

## 原发现复核

- **N1 已修**：开户在起步事务（`:987`）与每系统开始事务（`:999`）都过 `assertCanProvisionOrResume`（`:489-503`）；停用判断依据 `provision_run` 与映射（`:436-452`），被拒时不建步骤、不调 `provisionTenant`。
- **N2 已修**：停用起步事务先取租户咨询锁（`:510`），拒绝进行中的开户/恢复（`:1117`），同事务建好全部 SUSPEND 步骤（`:1140-1157`）；之后开户/恢复被 `hasActiveSuspend` 拒绝。僵尸步骤落地时由 `suspendedAfterStepStart`（`:471-485`）判废并补停（`:1034`、`:1225`）。单锁、同会话可重入，与 `ext_tenant_map` 行锁无环。
- **N3 已修**：同号重放已完成删除时复核 `hasAnyTenantData`，有残留补删，失败记入 `failedSystems`（`:1516-1538`）。补删失败分支锁定测试未覆盖，评审复现 D 实测：补删抛错时 `completed:false`，下次重放收敛为 `completed:true`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `packages/oss-governance/src/db-governance.ts:1220-1237` | A：停用结果路径缺少与 R2-2 对称的作废检查。停用卡住超过 15 分钟租约后新号 RESUME 报完成，僵尸 SUSPEND 落地又把全部系统停住并写停用审计。方向是多停（失败关闭），影响可用性与账面一致。建议持锁检查“本步骤之后是否有成功的 RESUME” | 实测（PGlite，复现 A） | 登记 FIX-M-J5-G |
| 低 | `db-governance.ts:459-468`、`436-452`、`624-633`；`packages/db/migrations/0145_j5_oss_tenancy.sql:105,170` | B：先后判断用 `created_at`/`started_at`（事务开始时间 `now()`），真实串行顺序由稍后取得的咨询锁决定；停用事务早开始晚取锁时，旧 RESUME 重放可绕过 R2-1（回拨 1ms 模拟可复现，收款系统映射变 ACTIVE）。窗口很窄。建议取锁后用 `clock_timestamp()` 或单调序列 | 实测（回拨时间戳模拟，复现 B/C）+ 竞态可行性读代码推断 | 登记 FIX-M-J5-G |
| 低 | `db-governance.ts:1048-1067`、`1239-1251`、`648-661` | C：僵尸落地后补停失败时外部仍可用，需人工重放收口；无告警或审计，返回值分不出补停成败 | 读代码推断 | 登记 FIX-M-J5-G |
| 低 | `db-governance.ts:1170`、`447` | D：系统退役后其 SUSPENDED 映射无法 RESUME，永久挡住开户（失败关闭，实现方已自认） | 读代码推断 | 已知，建议 |
| 低 | `db-governance.ts:1117-1119`、`378` | E：开户/恢复卡在外部调用时停用最多被拒一个租约（15 分钟）；停用卡住超租约且未停成任何系统时开户/恢复会被放行（前半实现方已自认） | 读代码推断 | 已知，建议 |
| 低 | `db-governance.ts:1516-1531` | F：重放删除时的复核补删不写 `provision_run` 与审计，`recheckErr` 被丢弃；锁定测试未覆盖补删失败分支 | 实测（复现 D） | 登记 FIX-M-J5-G |
| 低 | `db-governance.ts:1166`、`1214`、`1234` | G：有停用历史但无映射的租户 RESUME 时在外部建对象却不写 `ext_tenant_map`；删除仍可由 `hasAnyTenantData` 查到，属 R2-4 预期行为 | 读代码推断 | 建议 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j5-f-tests.json`、`…-round2-tests.json`、`…-round3-tests.json`，均 `ok:true`；另核 13 份 J5 相关清单均 ok。
- `pnpm --filter @platform/oss-governance run test`：16 个文件、138/138 通过；`run typecheck` 通过。
- 评审复现脚本未入库（会话草稿区），4 个用例 A–D，结果见发现表。
- 统一验收门禁：`pnpm accept` 未跑（只读评审）。**未在真库验证**。
