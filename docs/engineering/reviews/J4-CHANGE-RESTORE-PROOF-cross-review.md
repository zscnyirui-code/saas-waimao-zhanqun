# 独立交叉评审报告：J4-CHANGE-RESTORE-PROOF

- **评审任务 ID**：`XR-J4-CHANGE-RESTORE-PROOF`
- **原任务 ID**：`J4-CHANGE-RESTORE-PROOF`（锁测清单 `.eng/test-locks/J4-CHANGE-RESTORE-PROOF-tests.json`）
- **实现作者**：`dot1`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-22`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅三步变更计划与可信恢复证明校验逻辑（`packages/migration-auditor/src/env-and-release.ts` 中 `validateThreeStepDbChangePlan` 与 `validateThreeStepDbChangePlanWithDb` 对 `targetVersion`、`backupId` 与 `readRestoreHistory` 的严格核验）及锁定验收测试：
- `packages/migration-auditor/src/env-and-release.ts`
- `packages/migration-auditor/tests/j4-change-restore-proof.test.ts`
- `.eng/test-locks/J4-CHANGE-RESTORE-PROOF-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/J4-CHANGE-RESTORE-PROOF-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/migration-auditor exec vitest run tests/j4-change-restore-proof.test.ts` → `1 passed (1)`、`42 passed (42)`（7466ms）

## 2. 六维必查项核验

### 租户隔离
恢复证明校验与 PGlite 双写开关核查均限定在平台 `app_platform` 角色（`OPERATIONS` 员工账号）下执行，只读依赖 `readRestoreHistory` 仅接收 `{ changeId, targetVersion, backupId }` 三元组，不透传计划 SQL 或触达租户数据面。

### 权限矩阵
请求方若在计划体中伪造自报字段（`restoreHistory`、`rollbackReady: true`、`readRestoreHistory`）且服务未接入可信读取端，均被一律忽略并判 `rollbackReady: false`；查库入口 `validateThreeStepDbChangePlanWithDb` 发现双写开关不存在时覆写为 `valid: false, rollbackReady: false`，防止静态结果绕过数据库实校验。

### 幂等性
旧版不含 `targetVersion`/`backupId` 的计划保持原结构校验形态（不注入 `rollbackReady: true`）；当存在历史失败后复测成功的冻结记录列表 `[failure, success]` 时，读取端零改写原历史且采用最新成功结论；反之若最新记录为失败（`[success, failure]`），绝不回捞旧成功。

### 错误处理
完整拦截 10 类残缺或错类型请求字段、20 类畸形/错配/复用核验编号/缺失或重复或不明阶段/混入他项记录的历史数据，以及任意缺失 `EXPAND`/`MIGRATE_DUAL_WRITE`/`CONTRACT` 任一阶段恢复证据的情形；可信来源临时抛错时不沿用上次缓存成功结论，全部收敛为 `rollbackReady: false`；且核验证据绝不覆盖原有 `backupVerified`/空 `sql`/空 `rollbackSql` 门禁。

### 敏感数据
当 `readRestoreHistory` 抛出携带敏感哨兵文本的异常时，本地入口与查库入口返回结果的序列化内容中均零泄露哨兵字符串。

### 规格逐条对照
逐条核对 J4-CHANGE-RESTORE-PROOF（#102 第二项 / #721）结构校验与回退就绪解耦、三元组精确绑定、防自报伪造、复测追溯与防回捞、三阶段完备性与开关查库强联动全部要求，42 项锁定测试全绿且锁测 SHA-256 零篡改。结论 `APPROVED`。
