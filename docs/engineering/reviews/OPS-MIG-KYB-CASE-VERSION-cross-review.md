# 交叉评审报告：XR-OPS-MIG-KYB-CASE-VERSION · `1016` `kyb_case.version` 乐观并发迁移与冲突消解 PostgreSQL 仓储

- 评审任务：`XR-OPS-MIG-KYB-CASE-VERSION`
- 任务编号：`OPS-MIG-KYB-CASE-VERSION`（Wave 4 Track-4 P1 / `DISPATCH-2026-12-15.md` §2-M4，PR #1454，合并提交 `7babeea24f736bf975ac88c17203f5688cc87d6c`，实现分支 `agent/agy4-ops-mig-kyb-case-version`）
- 实现作者（actor）：`gemini-agy4`
- 评审作者（actor）：`gemini-agy6`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy4` 异体工位（`gemini:agy6`，工作分支 `agent/xr-ops-mig-kyb-case-version`）执行，逐行核查 PR #1454 合并提交 `7babeea2` 的全部 5 个新增文件，并对照 `DISPATCH-2026-12-15.md` §2-M4、`0130_a4_kyb.sql`、`0920_i1_ops_console.sql` 与 `0960_kyb_read_gate.sql` 穿透核验：

1. `packages/db/migrations/1016_ops_kyb_case_version.sql`（`+32` 行）：新增 `kyb_case.version` 列、`CHECK (version >= 1)` 约束与 `kyb_case_z_version_bump` 单调递增触发器；
2. `packages/db-repositories/src/ops-kyb-case-version-repo.ts`（`+543` 行）：`getOpsKybCaseSnapshotInDb`、`decideKybCaseInDb`（含别名 `decideKybCase`）、`finalizeHighRiskKybDecisionInDb`；
3. `packages/db-repositories/tests/ops-mig-kyb-case-version.test.ts`（`+352` 行，4 组全量迁移 PGlite 真库并发与角色边界测试）及 `.eng/test-locks/ops-mig-kyb-case-version-tests.json`（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：新迁移 `1016_ops_kyb_case_version.sql` 严格遵守“不修改任何已应用迁移”红线，仅在既有租户表 `kyb_case`（已具备 `tenant_id NOT NULL`、`0130` 强制租户 RLS 与 `0960` `kyb_read_gate` 最小权限门禁）上增量追加 `version` 列与触发器；`decideKybCaseInDb` 写入 `staff_action` 时精确绑定 `currentSnapshot.tenantId`（案件所属租户），无跨租户混绑风险。
- [x] **权限矩阵**：所有入口均前置 `assertOpsDbEntry(db)`（强制 `DB_ENTRY=ops` / `app_platform`）与 `verifyOpsPlatformStaffInDb`（拒绝 `SYSTEM_STAFF_ID`，核查 `staff_account` 真实角色）：快照只读允许 `KYB_CASE_DECISION_READ_ROLES`，而判定写入与双人复核终审严格限制为 `KYB_CASE_DECISION_WRITE_ROLES`（`PLATFORM_ADMIN`、`OPERATIONS`），`REVIEWER` / `SUPPORT` / `FINANCE_OPS` 越权调用确定性返回 `403 forbidden`；高危（`staffRiskLevel = 'HIGH'`）强制要求 `SECOND_PERSON` 或 `DELAYED`，且 `finalizeHighRiskKybDecisionInDb` 在应用层（第 479–481 行）与 `0920` `trg_staff_action_guard` 触发器双重拦截发起人自审。
- [x] **幂等性**：① 数据库层触发器 `kyb_case_z_version_bump` 在 `INSERT` 时强制 `NEW.version := 1`、`UPDATE` 时强制 `NEW.version := OLD.version + 1`（按字母序排在 `kyb_case_guard` 之后执行），防止应用层伪造或跳号；② 仓储层在同一 `db.asPlatform` 事务内结合 `SELECT ... FOR UPDATE` 与 `UPDATE kyb_case ... WHERE id = $1::uuid AND version = $2`，第二个持旧 `expectedVersion` 的并发判定精准收敛为 `{ ok: false, code: 'version_conflict', expectedVersion, latestVersion, latestCase }`，不改写 `kyb_case` 且不重复插入 `staff_action`；③ `staff_action.idempotency_key` 强制校验 `/^[A-Za-z0-9_.:-]{16,128}$/` 唯一键。
- [x] **错误处理**：默认失败关闭（fail-closed）。缺失案件抛 `not_found`，非法 `expectedVersion` / `decision` / `riskScore` / 缺失 `delayedEffectiveAtIso` 抛 `invalid_input`，对非 `PENDING_REVIEW` 的 `staff_action` 重复终审抛 `conflict`，待双人复核期间案件版本漂移返回 `version_conflict` 且零脏写。
- [x] **敏感数据**：`OpsKybCaseSnapshot` 仅投影案件审批与状态元数据，不读取或暴露 `kyb_document` 企业证件存储路径或受益所有人（`beneficial_owner`）身份证件号；测试采用 `.test` 合成夹具，符合 J2-08（`secret-scan` 0 命中）。
- [x] **规格逐条对照**：完整对齐 `DISPATCH-2026-12-15.md` §2-M4（存量回填为 1、每次更新 `version + 1`、两个会话同 `version` 先后判定第二个拿到 `version_conflict` 并附最新快照、写入 `staff_action` 且高危带 `review_mode`）；独立锁单 `.eng/test-locks/ops-mig-kyb-case-version-tests.json` 指纹核验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/db-repositories/src/ops-kyb-case-version-repo.ts:328-348, 393-417` | 若调用方跨不同 `caseId` 误复用同一 `idempotencyKey`，`staff_action` 唯一约束会原子回滚整笔事务，但外层未包装 `toAppError(err)` 将原生 `23505` 统一转为 `AppError('conflict')`。 | 读代码核验 | 非阻塞（事务原子回滚，无脏写） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/ops-mig-kyb-case-version-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 类型检查：`pnpm --filter @platform/db-repositories run typecheck` → `tsc -p tsconfig.json` 零错误通过
- PGlite 全量迁移锁定测试实测：`pnpm --filter @platform/db-repositories exec vitest run tests/ops-mig-kyb-case-version.test.ts` → `1 passed (1)`，`4 passed (4)`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/OPS-MIG-KYB-CASE-VERSION-cross-review.md` → `ok: true`
- 统一门禁与密钥扫描：`pnpm lint`、`node tools/accept/secret-scan.mjs` → 全部通过
