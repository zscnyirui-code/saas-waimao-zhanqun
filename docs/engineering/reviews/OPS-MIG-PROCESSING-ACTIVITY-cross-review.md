# 交叉评审报告：XR-OPS-MIG-PROCESSING-ACTIVITY · `1017` O30 数据地图 `processing_activity` 只追加迁移与 O46.MAP PostgreSQL 仓储

- 评审任务：`XR-OPS-MIG-PROCESSING-ACTIVITY`
- 任务编号：`OPS-MIG-PROCESSING-ACTIVITY`（Wave 4 Track-4 P1 / `DISPATCH-2026-12-15.md` §2-M2，PR #1458，合并提交 `13b86d67`，实现分支 `agent/agy4-ops-mig-processing-activity`）
- 实现作者（actor）：`gemini-agy4`
- 评审作者（actor）：`gemini-agy6`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy4` 异体工位（`gemini:agy6`，工作分支 `agent/xr-ops-mig-processing-activity`）执行，逐行核查 PR #1458 合并提交 `13b86d67` 的全部 5 个新增文件，并对照 `DISPATCH-2026-12-15.md` §2-M2、`0930_i5_compliance.sql` 与全库不变量套件核验：

1. `packages/db/migrations/1017_ops_processing_activity.sql`（`+104` 行）：新建 `processing_activity` 只追加表、`trg_processing_activity_guard` 触发器、`app_secure_platform_table` + `app_make_append_only` 权限收口及 `table_registry` 登记；
2. `packages/db-repositories/src/ops-processing-activity-repo.ts`（`+569` 行）：`listProcessingActivitiesInDb`、`appendProcessingActivityVersionInDb`、`listO46DataMapViewInDb`；
3. `packages/db-repositories/tests/ops-mig-processing-activity.test.ts`（`+290` 行，2 组全量迁移 PGlite 只追加、版本单调、子处理方引用及角色边界验收测试）及 `.eng/test-locks/ops-mig-processing-activity-tests.json`（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：新迁移 `1017_ops_processing_activity.sql` 未改动任何已应用迁移；新表 `processing_activity` 为平台级合规登记表（`tenant_id` 不适用），通过 `SELECT app_secure_platform_table('processing_activity', false)` 与 `table_registry (kind = 'PLATFORM', module = 'I5', append_only = true, public_read = false)` 启用强制行级安全并对 `app_user`（商户）与 `app_public`（买家端）零授权。
- [x] **权限矩阵**：数据库层通过 `app_make_append_only('processing_activity')` 收回所有角色的 `UPDATE` / `DELETE` / `TRUNCATE` 权限，仅向 `app_platform` 开放 `SELECT, INSERT`，且 `BEFORE INSERT` 触发器调用 `a5_require_staff(NEW.created_by, ...)` 核验在任员工；仓储层前置 `assertOpsDbEntry(db)` 与 `verifyOpsPlatformStaffInDb`，将追加写入严格限制为 `PLATFORM_ADMIN` / `OPERATIONS`（`REVIEWER` / `SUPPORT` / `FINANCE_OPS` 写操作抛 `403 forbidden`）。
- [x] **幂等性**：`appendProcessingActivityVersionInDb` 在事务内对 `code` 获取事务级咨询锁 `pg_advisory_xact_lock(hashtext('processing_activity:' || $1))` 串行化同 `code` 并发改版，配合 `UNIQUE (code, version)`、触发器首版 `1` / 后续 `prev.version + 1` 强制连续递增及 `staff_action.idempotency_key` 唯一约束，彻底杜绝并发跳号或重复提交。
- [x] **错误处理**：默认失败关闭（fail-closed）。应用层与数据库触发器双重拦截：① 引用未在 `subprocessor.code` 登记的服务商代码时返回 `{ ok: false, code: 'unknown_subprocessor_codes', unknownCodes }`（数据库层亦抛 `23503`）；② 新版 `effective_from` 早于上一版时返回 `{ ok: false, code: 'effective_from_before_previous', previousVersion, previousEffectiveFromIso }`（数据库层亦抛 `23514`），零脏写。
- [x] **敏感数据**：`listO46DataMapViewInDb` 只读投影主动剔除 `id` 与 `created_by` 内部员工 UUID，仅暴露合规数据地图公开元数据与关联 `retention_policy` 保留期；追加操作同步落盘 `COMPLIANCE_CONFIG_CHANGE` `staff_action` 与 `audit_log`；测试采用合成夹具，符合 J2-08（`secret-scan` 0 命中）。
- [x] **规格逐条对照**：逐条对齐 `DISPATCH-2026-12-15.md` §2-M2 全部表结构、CHECK 约束、`table_registry`、仓储签名与三项核心验收条件；独立锁单 `.eng/test-locks/ops-mig-processing-activity-tests.json` 指纹核验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/db-repositories/src/ops-processing-activity-repo.ts:445-469` | 与同批运营仓储一致，跨不同 `code` 误复用同一 `idempotencyKey` 时由 `staff_action` 唯一约束原子回滚整笔事务，后续可外包 `toAppError(err)` 统一转换 `23505` 为 `AppError('conflict')`。 | 读代码核验 | 非阻塞（事务原子回滚，无脏写） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/ops-mig-processing-activity-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 类型检查：`pnpm --filter @platform/db-repositories run typecheck` → `tsc -p tsconfig.json` 零错误通过
- PGlite 全量迁移锁定测试实测：`pnpm --filter @platform/db-repositories exec vitest run tests/ops-mig-processing-activity.test.ts` → `1 passed (1)`，`2 passed (2)`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/OPS-MIG-PROCESSING-ACTIVITY-cross-review.md` → `ok: true`
- 统一门禁与密钥扫描：`pnpm lint`、`node tools/accept/secret-scan.mjs` → 全部通过
