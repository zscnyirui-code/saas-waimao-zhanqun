# 交叉评审报告：XR-H1-POLICY-ROUTE-KEY · 恢复平台公开文案策略在全迁移库的登记与更新

- 评审任务：`XR-H1-POLICY-ROUTE-KEY`
- 任务编号：`H1-POLICY-ROUTE-KEY`（PR #1155，合并提交 `7a0968f322f04f43f3e3cd9ec143a5127c1e2db6`，实现分支 `agent/agy1-h1-policy-route-key`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy2`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现工位（`gemini:agy2`，独立工作树 `w120`，分支 `agent/agy2-xr-h1-policy-route-key`）执行，逐行复核 PR #1155 合并提交 `7a0968f3` 的全部变更文件，并穿透核查底层迁移 `packages/db/migrations/0200_h1_model_routing.sql`：

1. `packages/db-repositories/src/extended-ops-and-workflow-repo.ts`（第 457–572 行）：`registerModelPolicyByPlatform` 适配四列唯一约束 `model_policy_route_key` 并保留旧 `0001-0006` 基线兼容；
2. `packages/db-repositories/src/extended-sql-repos.ts`（第 244–256 行）：`registerModelPolicyByPlatform` 入参接口扩充 `RESTRICTED` 数据级别及 `fallbackEndpointId`、`requiresCnConsent`、`requiresEligibility`、`enabled` 可选字段；
3. `packages/db-repositories/tests/h1-policy-route-key.test.ts`（`326` 行）与 `.eng/test-locks/h1-policy-route-key-tests.json`（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离（平台角色与租户隔离）**：`registerModelPolicyByPlatform` 全程在 `db.asPlatform({ staffId, reason: input.reason }, async (tx) => ...)` 下运行，仅限平台运营角色 `app_platform` 写入全局 `model_policy` 配置表，不向 `app_public` 或租户角色放开写权限。`insertAuditLog` 显式写入 `tenantId: null` 与 `actor: { type: 'STAFF', id: staffId }`，与写入操作同事务原子提交；触发器拒绝时整体回滚，不留脏审计记录。
- [x] **权限矩阵（参数化 SQL 防注入与输入校验）**：`staffId`、`primaryEndpointId` 及非 `null` 的 `fallbackEndpointId` 均经 `assertUuidInput` 校验；`taskKey` 经 `assertNonEmptyText` 校验；`requiresCnConsent`、`requiresEligibility`、`enabled` 非 `undefined` 时严格校验布尔类型（否则抛 `AppError('invalid_input', ...)`）。`schemaProbe` 为无外部参数的静态 `pg_constraint` 目录查询（`conrelid = 'public.model_policy'::regclass`）；全迁移库与旧基线两条 `INSERT ... ON CONFLICT ... DO UPDATE` 分支分别采用 `$1..$11` / `$1..$9` 参数化占位符并显式标注 `::boolean`、`::uuid`、`::int`，零 SQL 字符串拼接。
- [x] **幂等性（route_key 幂等登记与更新）**：全迁移库下按 `0200_h1_model_routing.sql:376-377` 定义的四列唯一约束 `model_policy_route_key (task_key, data_level, requires_cn_consent, requires_eligibility)` 执行 `ON CONFLICT ... DO UPDATE ... RETURNING id`，同四列键重复登记保持原 `policyId` 不换号；不同 `data_level` 或不同条件列（如 `INTERNAL` 默认路由与 `INTERNAL` + `requires_cn_consent = true`）并存互不覆盖。通过 `hasFallbackArg` / `hasEnabledArg` 标志位配合 `CASE WHEN ... THEN EXCLUDED... ELSE model_policy... END` 实现“未传参数保留原值、显式传入则更新”，避免幂等更新时误清空备用端点或覆盖启用状态。
- [x] **错误处理（全量迁移库契约一致性与 fail-closed）**：`extended-sql-repos.ts:248` 将 `dataLevel` 扩充至 `'PUBLIC' | 'INTERNAL' | 'PERSONAL' | 'RESTRICTED'`，与 `0200_h1_model_routing.sql:341` 的 `model_policy_data_level_check` 严格一致。旧 `0001-0006` 基线库缺失 `model_policy_route_key` 约束且调用方传入 `requiresCnConsent === true` 或 `requiresEligibility === true` 时，第 489–491 行失败关闭抛 `AppError('precondition_failed', ...)`，绝不静默丢弃合规条件；空返回行抛 `AppError('internal', ...)`，不静默吞错。底层 `trg_model_policy_route_guard`（`MG001`/`MG002`/`MG003`）与 `model_policy_pii_guard` 触发器完整保留。
- [x] **敏感数据**：变更范围仅涉及全局模型路由元数据（端点 UUID、任务键、数据级别、限额与超时参数），不存储或回显任何 PII、密钥或真实商户数据（测试使用 `.test` / `.example` 合成夹具，符合 J2-08）。
- [x] **规格逐条对照（锁测真实性）**：对照 `0200_h1_model_routing.sql`（H1-13）与任务目标逐项核验：`.eng/test-locks/h1-policy-route-key-tests.json` 单文件 SHA-256 指纹核验通过；主仓实跑双库（全迁移库 + 旧 `0001-0006` 基线库）PGlite 锁测 `2/2` 全绿，实测覆盖四列唯一键新增、同任务多条件路由并存、同键更新不换号、跨事务重读、`model_policy.register` 审计一致性、`MG002` 与 `allows_personal_data` 触发器拦截及回滚无脏审计。

## 三、发现清单

未发现任何高危（High）或中危（Medium）安全、隔离、SQL 注入或幂等缺陷；记录 2 项低危非阻塞观察供后续维护参考：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/db-repositories/tests/h1-policy-route-key.test.ts:223-256` | 锁测已实测拦截 `MG002` 与 `allows_personal_data`，但未单独补充 `MG001`（`RESTRICTED`）、`MG003`（`RESTRICTED_VENDOR`）、旧基线传 `requiresCnConsent=true` 触发 `precondition_failed` 以及 `fallbackEndpointId`/`enabled` 未传时保留原值的边界断言。 | 读代码核验 | 非阻塞（源码与底层触发器已强制生效） |
| 低（观察 O-02） | `packages/db-repositories/src/extended-ops-and-workflow-repo.ts:560-567` | `model_policy.register` 审计 `metadata` 已记录 `taskKey`、`dataLevel`、`primaryEndpointId`、`reason` 及条件性 `fallbackEndpointId`/`requiresCnConsent`/`requiresEligibility`，未记录 `enabled` 字段变更值；后续后台需要追溯启停操作时可按需补充。 | 读代码核验 | 非阻塞 |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/h1-policy-route-key-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实跑（主仓）：`pnpm --filter @platform/db-repositories exec vitest run tests/h1-policy-route-key.test.ts` → `1 passed (1)`，`2 passed (2)`（`6571ms`）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/H1-POLICY-ROUTE-KEY-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy1", "reviewer": "gemini-agy2", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6086 个文件，0 处疑似密钥`
